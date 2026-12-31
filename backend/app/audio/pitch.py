from __future__ import annotations

from dataclasses import dataclass, field

import librosa
import numpy as np

from app.audio.drone import detect_drone
from app.audio.preprocess import FRAME_LENGTH, HOP_LENGTH, frame_rms

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FMIN_HZ = float(librosa.note_to_hz("C2"))
FMAX_HZ = float(librosa.note_to_hz("C7"))
MIN_MIDI = 36
MAX_MIDI = 96
VOICED_PROB_MIN = 0.28
STABLE_CENTS_MAX = 45.0
STABILITY_WINDOW = 7
OCTAVE_TOLERANCE = 0.85
DEFAULT_A4_HZ = 440.0

# Quiet-note evidence. Thresholds were chosen on synthetic audio.
MIN_RUN_FRAMES = 9
MAX_RUN_GAP = 4
SAME_PITCH = 0.65  # semitones
RECOVERY_DEPTH = 10 ** (-36 / 20)
RECOVERY_NOISE_RATIO = 2.2
EDGE_MAX_FRAMES = 12
EDGE_WINDOW = 12
EDGE_LEVEL = 10 ** (-16 / 20)
EDGE_EXTEND = 8
TAIL_LOOKBACK_SECONDS = 1.0
TAIL_DROP = 10 ** (-10 / 20)
TAIL_MIN_RISE_DB = 12.0
DECAY_LOOKBACK_SECONDS = 2.0
DECAY_PITCHED_FRACTION = 0.5
DECAY_ABOVE_NOISE = 2.0
DECAY_HEAD_FRAMES = 16
DECAY_BODY_FRAMES = 24
DECAY_BODY_LEVEL = 0.5
STEP_MIN_DROP = 10 ** (-12 / 20)
STEP_MAX_INTERVAL = 12.5  # semitones
STEP_MAX_GAP_SECONDS = 0.3
STEP_MAX_LINGER = 0.35
TAIL_MIN_SOURCE_FRAMES = 5
MIN_EVENT_SECONDS = 0.10
EVENT_WINDOW_SECONDS = 0.02
EVENT_HOP_SECONDS = 0.005
EVENT_RANGE = 10 ** (-10 / 20)
DRONE_LEFTOVER_FRACTION = 0.8


@dataclass(frozen=True)
class PitchTrack:
    times: np.ndarray
    f0_hz: np.ndarray
    midi: np.ndarray
    voiced: np.ndarray
    confidence: np.ndarray
    voiced_prob: np.ndarray
    rms: np.ndarray
    hop_seconds: float
    reference_hz: float
    # Frames admitted by the quiet-note paths. Only these are checked for reverb tails.
    guarded: np.ndarray | None = field(default=None, repr=False, compare=False)


def midi_note_name(note: int) -> str:
    octave = (note // 12) - 1
    return f"{NOTE_NAMES[int(note) % 12]}{octave}"


def hz_to_midi(frequency: np.ndarray | float, reference_hz: float = DEFAULT_A4_HZ) -> np.ndarray | float:
    reference = float(reference_hz) if reference_hz > 0 else DEFAULT_A4_HZ
    values = np.asarray(frequency, dtype=np.float64)
    midi = 69.0 + 12.0 * np.log2(np.maximum(values, 1e-9) / reference)
    if np.isscalar(frequency):
        return float(midi)
    return midi


def midi_to_hz(midi: np.ndarray | float, reference_hz: float = DEFAULT_A4_HZ) -> np.ndarray | float:
    reference = float(reference_hz) if reference_hz > 0 else DEFAULT_A4_HZ
    values = np.asarray(midi, dtype=np.float64)
    hz = reference * np.power(2.0, (values - 69.0) / 12.0)
    if np.isscalar(midi):
        return float(hz)
    return hz


def track_pitch(
    audio: np.ndarray,
    sample_rate: int,
    *,
    reference_hz: float = DEFAULT_A4_HZ,
    noise_floor: float = 0.0,
    low_level: bool = False,
    drone_hz: float | None = None,
    fallback_audio: np.ndarray | None = None,
) -> PitchTrack:
    f0, voiced_flag, voiced_probs = librosa.pyin(
        audio,
        fmin=FMIN_HZ,
        fmax=FMAX_HZ,
        sr=sample_rate,
        frame_length=FRAME_LENGTH,
        hop_length=HOP_LENGTH,
        resolution=0.1,
        max_transition_rate=35.92,
        switch_prob=0.01,
        no_trough_prob=0.01,
    )
    times = librosa.times_like(f0, sr=sample_rate, hop_length=HOP_LENGTH)
    hop_seconds = HOP_LENGTH / sample_rate
    rms = frame_rms(audio, sample_rate)
    if rms.shape[0] != f0.shape[0]:
        rms = np.resize(rms, f0.shape[0])

    midi = np.full(f0.shape, np.nan, dtype=np.float64)
    valid = np.isfinite(f0) & (f0 > 0)
    midi[valid] = hz_to_midi(f0[valid], reference_hz)
    midi = _correct_octave_jumps(midi, voiced_flag)
    midi = _median_filter_midi(midi, np.isfinite(midi), width=5)

    stability = _pitch_stability(midi)
    energy_ok = _energy_mask(rms, noise_floor)
    probs = np.nan_to_num(np.asarray(voiced_probs, dtype=np.float64), nan=0.0)
    pitched = np.asarray(voiced_flag, dtype=bool) & np.isfinite(midi)
    recovered = _recover_quiet_frames(
        audio, sample_rate, rms, midi, pitched, probs, energy_ok, noise_floor, reference_hz, low_level
    )
    energy_ok = energy_ok | recovered
    voiced = np.zeros(f0.shape[0], dtype=bool)
    confidence = np.zeros(f0.shape[0], dtype=np.float64)

    for index in range(f0.shape[0]):
        pitch = midi[index]
        prob = float(voiced_probs[index]) if np.isfinite(voiced_probs[index]) else 0.0
        stable = bool(stability[index] >= 0.55)
        flagged = bool(voiced_flag[index]) and np.isfinite(pitch)
        is_voiced = flagged and energy_ok[index] and (prob >= VOICED_PROB_MIN or stable)
        voiced[index] = is_voiced
        if not is_voiced:
            confidence[index] = 0.0
            continue
        peak_rms = float(np.percentile(rms, 90)) if rms.size else 0.0
        snr_floor = noise_floor if noise_floor < 0.45 * max(peak_rms, 1e-6) else 0.08 * peak_rms
        snr = float(np.clip((rms[index] - snr_floor) / (rms[index] + 1e-6), 0.0, 1.0))
        confidence[index] = float(
            np.clip(0.30 * prob + 0.45 * stability[index] + 0.25 * snr, 0.0, 1.0)
        )

    if low_level:
        kept = voiced & _gate_low_level(audio, sample_rate, rms, midi, voiced, probs)
        if drone_hz is not None and fallback_audio is not None:
            drone_pitch = float(hz_to_midi(drone_hz, reference_hz))
            # A steady tone is only a drone when other melody is present. Alone, it stays a note.
            if _drone_remains(midi, voiced, probs, drone_pitch) or not _has_other_melody(midi, kept, probs, drone_pitch):
                fallback_rms = frame_rms(fallback_audio, sample_rate)
                return track_pitch(
                    fallback_audio,
                    sample_rate,
                    reference_hz=reference_hz,
                    noise_floor=float(np.percentile(fallback_rms, 15)),
                    low_level=True,
                )
        voiced = kept
        confidence[~voiced] = 0.0

    corrected_f0 = np.full(f0.shape, np.nan, dtype=np.float64)
    corrected_f0[voiced] = midi_to_hz(midi[voiced], reference_hz)
    return PitchTrack(
        times=np.asarray(times, dtype=np.float64),
        f0_hz=corrected_f0,
        midi=midi,
        voiced=voiced,
        confidence=confidence,
        voiced_prob=np.asarray(voiced_probs, dtype=np.float64),
        rms=rms,
        hop_seconds=hop_seconds,
        reference_hz=float(reference_hz),
        guarded=voiced.copy() if low_level else recovered & voiced,
    )


def _median_filter_midi(midi: np.ndarray, voiced: np.ndarray, width: int) -> np.ndarray:
    filtered = midi.copy()
    half = max(1, width // 2)
    for index in range(len(midi)):
        if not voiced[index] or not np.isfinite(midi[index]):
            continue
        window = midi[max(0, index - half) : index + half + 1]
        voiced_window = window[np.isfinite(window)]
        if voiced_window.size:
            filtered[index] = float(np.median(voiced_window))
    return filtered


def _correct_octave_jumps(midi: np.ndarray, voiced_flag: np.ndarray) -> np.ndarray:
    # Only brief glitches are corrected. Pulling frames toward the median of the
    # whole recording would also flatten genuine octave leaps.
    corrected = midi.copy()
    voiced_values = corrected[np.isfinite(corrected) & voiced_flag]
    if voiced_values.size < 4:
        return corrected
    for index in range(len(corrected)):
        if not np.isfinite(corrected[index]):
            continue
        local = corrected[max(0, index - 6) : index + 7]
        local = local[np.isfinite(local)]
        reference = float(np.median(local))
        delta = corrected[index] - reference
        if abs(abs(delta) - 12.0) <= OCTAVE_TOLERANCE:
            corrected[index] = corrected[index] - 12.0 * np.sign(delta)
        elif abs(abs(delta) - 24.0) <= OCTAVE_TOLERANCE:
            corrected[index] = corrected[index] - 24.0 * np.sign(delta)
    return corrected


def _energy_mask(rms: np.ndarray, noise_floor: float) -> np.ndarray:
    if rms.size == 0:
        return np.zeros(0, dtype=bool)
    peak = float(np.percentile(rms, 90))
    floor = float(max(noise_floor, 1e-6))
    # A sustained hum has no quiet frames, so a high percentile "floor" is not noise.
    if peak <= 1e-6:
        return np.zeros(rms.shape, dtype=bool)
    if floor >= 0.45 * peak:
        threshold = max(0.18 * peak, 0.012)
    else:
        threshold = max(floor * 2.2, 0.12 * peak, 0.012)
    return rms >= threshold


def _voiced_runs(mask: np.ndarray, blocked: np.ndarray | None = None) -> list[tuple[int, int]]:
    """Half-open runs of True, bridging short gaps that contain no blocked frame."""
    index = np.flatnonzero(mask)
    if index.size == 0:
        return []
    runs, start = [], int(index[0])
    for a, b in zip(index[:-1].tolist(), index[1:].tolist()):
        gap = b - a - 1
        if gap > MAX_RUN_GAP or (gap and blocked is not None and blocked[a + 1 : b].any()):
            runs.append((start, a + 1))
            start = b
    runs.append((start, int(index[-1]) + 1))
    return runs


def _event_duration(audio: np.ndarray, sample_rate: int, start: int, end: int) -> float:
    """Seconds of audible energy in a run, on a finer envelope than the analysis window."""
    pad = int(0.05 * sample_rate)
    seg = np.asarray(audio[max(0, start * HOP_LENGTH - pad) : end * HOP_LENGTH + pad], dtype=np.float64)
    width, hop = int(EVENT_WINDOW_SECONDS * sample_rate), int(EVENT_HOP_SECONDS * sample_rate)
    if seg.size <= width:
        return 0.0
    energy = np.concatenate([[0.0], np.cumsum(seg**2)])
    at = np.arange(0, seg.size - width, hop)
    env = np.sqrt(np.maximum(energy[at + width] - energy[at], 0.0) / width)
    return float(np.sum(env >= np.percentile(env, 95) * EVENT_RANGE) * hop / sample_rate)


def _below_earlier_note(rms, midi, heard, start, end, pitch, hop_seconds) -> bool:
    before = slice(max(0, start - int(TAIL_LOOKBACK_SECONDS / hop_seconds)), start)
    same = heard[before] & (np.abs(midi[before] - pitch) < SAME_PITCH)
    return bool(same.any() and np.median(rms[start:end]) < TAIL_DROP * rms[before][same].max())


def _is_reverb_tail(rms, midi, heard, start, end, pitch, hop_seconds) -> bool:
    """A quieter return of a recent pitch that has no clear attack of its own."""
    if not _below_earlier_note(rms, midi, heard, start, end, pitch, hop_seconds):
        return False
    floor = float(rms[max(0, start - EDGE_WINDOW) : start + 1].min())
    rise = 20 * np.log10(max(float(np.median(rms[start:end])), 1e-12) / (floor + 1e-12))
    return bool(rise < TAIL_MIN_RISE_DB)


def _returns_after_other_note(rms, midi, heard, start, end, pitch, hop_seconds) -> bool:
    """Whether a run only resembles a tail: its pitch was a passing frame, or another note came between."""
    lo = max(0, start - int(TAIL_LOOKBACK_SECONDS / hop_seconds))
    same = heard[lo:start] & (np.abs(midi[lo:start] - pitch) < SAME_PITCH)
    level = float(np.median(rms[start:end]))
    sources = [
        lo + b
        for a, b in _voiced_runs(same)
        if b - a >= TAIL_MIN_SOURCE_FRAMES and level < TAIL_DROP * rms[lo + a : lo + b].max()
    ]
    if not sources:
        return True
    between = slice(sources[-1], start)
    other = heard[between] & (np.abs(midi[between] - pitch) >= SAME_PITCH) & (rms[between] * TAIL_DROP > level)
    return bool(other.sum() >= MIN_RUN_FRAMES)


def is_tail_fragment(track: PitchTrack, body: tuple[float, float], piece: tuple[float, float]) -> bool:
    """Whether a same-pitch piece split off a note is only its decaying tail."""
    if track.guarded is None:
        return False
    a, b, c, d = (int(np.searchsorted(track.times, t)) for t in (*body, *piece))
    if b <= a or d <= c or track.guarded[c:d].mean() < 0.5:
        return False
    level = float(np.median(track.rms[c:d]))
    if level >= TAIL_DROP * track.rms[a:b].max():
        return False
    floor = float(track.rms[max(a, c - EDGE_WINDOW // 2) : c + EDGE_WINDOW // 2].min())
    return bool(20 * np.log10(max(level, 1e-12) / (floor + 1e-12)) < TAIL_MIN_RISE_DB)


def _emerges_from_decay(rms, midi, pitched, base, start, end, hop_seconds, noise) -> bool:
    """Whether a run grows out of the lingering sound of an earlier note without a clear attack."""
    if start == 0:
        return False
    lookback = int(DECAY_LOOKBACK_SECONDS / hop_seconds)
    earlier = np.flatnonzero(base[max(0, start - lookback) : start] & pitched[max(0, start - lookback) : start])
    if earlier.size == 0:
        return False
    last = max(0, start - lookback) + int(earlier[-1])
    level = float(np.median(rms[start:end]))
    if rms[last] < level:
        return False
    floor = float(rms[max(0, start - EDGE_WINDOW) : start + 1].min())
    if 20 * np.log10(max(level, 1e-12) / (floor + 1e-12)) >= TAIL_MIN_RISE_DB:
        return False
    between = pitched[last + 1 : start]
    if between.size > MAX_RUN_GAP:
        # Sound still ringing above the clip's background since the earlier note ended.
        if between.mean() < DECAY_PITCHED_FRACTION or floor < DECAY_ABOVE_NOISE * noise:
            return False
        if between.size * hop_seconds > STEP_MAX_GAP_SECONDS:
            return True
        lingering = np.where(between, midi[last + 1 : start], np.nan)
        limit = STEP_MAX_LINGER
    else:
        # Joined directly to the earlier note. A legato step changes pitch at once; a tail lingers.
        head = midi[start : start + DECAY_HEAD_FRAMES]
        if np.mean(np.abs(head - midi[last]) < SAME_PITCH) < 0.75:
            return False
        lingering, limit = head, 0.75

    # A quieter note at the same pitch as the earlier body still looks like a tail.
    # The last accepted frame may already carry the next note's pitch, so compare with the body.
    recent = max(0, start - lookback) + earlier
    recent = recent[recent > last - DECAY_BODY_FRAMES]
    peak = float(rms[recent].max())
    body = float(np.median(midi[recent[rms[recent] >= DECAY_BODY_LEVEL * peak]]))
    pitch = float(np.median(midi[start:end][pitched[start:end]]))
    if level > STEP_MIN_DROP * peak or abs(pitch - body) > STEP_MAX_INTERVAL:
        return True
    return bool(np.mean(np.abs(lingering - body) < SAME_PITCH) >= limit)


def _attached_levels(rms, midi, pitched, base, start, end, pitch) -> list[float]:
    """Levels of accepted same-pitch stretches that directly adjoin a run."""
    levels, n = [], len(rms)
    for index, step in ((start - 1, -1), (end, 1)):
        gap = 0
        while 0 <= index < n and not base[index] and gap <= MAX_RUN_GAP:
            index += step
            gap += 1
        if gap > MAX_RUN_GAP or not 0 <= index < n:
            continue
        side = slice(max(0, index - EDGE_WINDOW + 1), index + 1) if step < 0 else slice(index, index + EDGE_WINDOW)
        near = base[side] & pitched[side]
        if near.sum() >= EDGE_WINDOW // 2 and abs(np.median(midi[side][near]) - pitch) < SAME_PITCH:
            levels.append(float(np.median(rms[side][near])))
    return levels


def _recover_quiet_frames(
    audio, sample_rate, rms, midi, pitched, probs, base, noise_floor, reference_hz, low_level=False
):
    """Frames rejected by _energy_mask that still carry convincing pitch evidence."""
    recovered = np.zeros(rms.shape, dtype=bool)
    if rms.size == 0 or not pitched.any():
        return recovered
    reference = max(float(np.percentile(rms, 90)), 0.5 * float(rms.max()))
    floor = float(noise_floor)
    if (~pitched).sum() >= MIN_RUN_FRAMES:
        floor = min(floor, float(np.median(rms[~pitched])))
    background = float(np.percentile(rms, 10))
    audible = ~base & pitched & (rms >= max(RECOVERY_NOISE_RATIO * floor, RECOVERY_DEPTH * reference))
    hop = HOP_LENGTH / sample_rate
    drone_pitches: list[float] | None = None

    for start, end in _voiced_runs(audible & (probs >= VOICED_PROB_MIN), base):
        length = end - start
        pitch = float(np.median(midi[start:end][pitched[start:end]]))
        attached = _attached_levels(rms, midi, pitched, base, start, end, pitch)
        if attached:
            if length > EDGE_MAX_FRAMES or min(attached) > EDGE_LEVEL * reference:
                continue
            if _below_earlier_note(rms, midi, base, start, end, pitch, hop):
                continue
        elif (
            length < MIN_RUN_FRAMES
            or (
                _is_reverb_tail(rms, midi, base | recovered, start, end, pitch, hop)
                and (low_level or not _returns_after_other_note(rms, midi, base | recovered, start, end, pitch, hop))
            )
            or (not low_level and _emerges_from_decay(rms, midi, pitched, base, start, end, hop, background))
            or _event_duration(audio, sample_rate, start, end) < MIN_EVENT_SECONDS
        ):
            continue
        if drone_pitches is None:
            drone = detect_drone(audio, sample_rate)
            drone_pitches = [float(hz_to_midi(f, reference_hz)) for f in drone.lines_hz] if drone else []
        if any(abs(pitch - d) < SAME_PITCH for d in drone_pitches):
            continue
        recovered[start:end] |= audible[start:end]
        for index, step in ((start - 1, -1), (end, 1)):
            for _ in range(EDGE_EXTEND):
                if not (0 <= index < rms.size and audible[index] and abs(midi[index] - pitch) < SAME_PITCH):
                    break
                recovered[index] = True
                index += step
    return recovered


def _gate_low_level(audio, sample_rate, rms, midi, voiced, probs) -> np.ndarray:
    """Keep whole voiced segments that contain sustained, confident pitch."""
    keep = np.zeros(voiced.shape, dtype=bool)
    hop = HOP_LENGTH / sample_rate
    for start, end in _voiced_runs(voiced):
        seg = slice(start, end)
        confident = voiced[seg] & (probs[seg] >= VOICED_PROB_MIN)
        if not any(b - a >= MIN_RUN_FRAMES for a, b in _voiced_runs(confident)):
            continue
        if _event_duration(audio, sample_rate, start, end) < MIN_EVENT_SECONDS:
            continue
        pitch = float(np.median(midi[seg][voiced[seg]]))
        if _is_reverb_tail(rms, midi, keep, start, end, pitch, hop):
            continue
        keep[seg] = True
    return keep


def _drone_remains(midi, voiced, probs, drone_pitch) -> bool:
    """True when a removed drone still dominates the residual."""
    while drone_pitch < MIN_MIDI:
        drone_pitch += 12.0
    left = voiced & (np.abs(midi - drone_pitch) < SAME_PITCH)
    return bool(left.size and left.mean() >= DRONE_LEFTOVER_FRACTION and np.median(probs[left]) >= VOICED_PROB_MIN)


def _has_other_melody(midi, voiced, probs, drone_pitch) -> bool:
    """Whether the residual holds a kept note away from the drone pitch and its octaves."""
    offset = np.abs((midi - drone_pitch + 6.0) % 12.0 - 6.0)
    other = voiced & (offset >= SAME_PITCH)
    return any(
        b - a >= MIN_RUN_FRAMES and (probs[a:b] >= VOICED_PROB_MIN).any() for a, b in _voiced_runs(other)
    )


def _pitch_stability(midi: np.ndarray) -> np.ndarray:
    scores = np.zeros(len(midi), dtype=np.float64)
    half = STABILITY_WINDOW // 2
    for index in range(len(midi)):
        window = midi[max(0, index - half) : index + half + 1]
        finite = window[np.isfinite(window)]
        if finite.size < 3:
            scores[index] = 0.0
            continue
        cents_std = float(np.std(finite) * 100.0)
        scores[index] = float(np.clip(1.0 - cents_std / STABLE_CENTS_MAX, 0.0, 1.0))
    return scores
