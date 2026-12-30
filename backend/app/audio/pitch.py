from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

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
    corrected = midi.copy()
    voiced_values = corrected[np.isfinite(corrected) & voiced_flag]
    if voiced_values.size < 4:
        return corrected
    global_median = float(np.median(voiced_values))
    for index in range(len(corrected)):
        if not np.isfinite(corrected[index]):
            continue
        local = corrected[max(0, index - 6) : index + 7]
        local = local[np.isfinite(local)]
        reference = float(np.median(local)) if local.size else global_median
        delta = corrected[index] - reference
        if abs(abs(delta) - 12.0) <= OCTAVE_TOLERANCE:
            corrected[index] = corrected[index] - 12.0 * np.sign(delta)
        elif abs(abs(delta) - 24.0) <= OCTAVE_TOLERANCE:
            corrected[index] = corrected[index] - 24.0 * np.sign(delta)
        elif abs(corrected[index] - global_median) >= 11.2 and abs(corrected[index] - 12.0 - global_median) < 1.0:
            corrected[index] -= 12.0
        elif abs(corrected[index] - global_median) >= 11.2 and abs(corrected[index] + 12.0 - global_median) < 1.0:
            corrected[index] += 12.0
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
