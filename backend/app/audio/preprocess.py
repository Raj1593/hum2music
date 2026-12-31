from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

from app.audio.drone import detect_drone

logger = logging.getLogger(__name__)

ANALYSIS_SR = 22050
HIGHPASS_HZ = 65.0
PEAK_TARGET = 0.89
ABS_SILENCE_RMS = 0.008
FRAME_LENGTH = 2048
HOP_LENGTH = 256
LOW_LEVEL_MIN_RMS = 0.001  # -60 dBFS before normalisation
LOW_LEVEL_MIN_FRAMES = 9


class AudioDecodeError(ValueError):
    """Raised when an upload cannot be decoded as audio."""


class AudioValidationError(ValueError):
    """Raised when decoded audio fails duration or content checks."""


@dataclass(frozen=True)
class PreprocessedAudio:
    samples: np.ndarray
    sample_rate: int
    original_sample_rate: int
    duration: float
    rms: float
    peak: float
    noise_floor: float
    silent: bool
    low_level: bool = False
    drone_hz: float | None = None
    # Normalised audio before drone removal, used if removal fails or no other melody is found.
    fallback_samples: np.ndarray | None = None


def load_mono(path: str | Path) -> tuple[np.ndarray, int]:
    file_path = Path(path)
    try:
        audio, sample_rate = sf.read(str(file_path), always_2d=True, dtype="float32")
        mono = np.mean(audio, axis=1)
        return mono.astype(np.float32), int(sample_rate)
    except Exception:
        logger.info("soundfile_decode_failed", extra={"path": file_path.name})

    try:
        mono, sample_rate = librosa.load(str(file_path), sr=None, mono=True)
        return np.asarray(mono, dtype=np.float32), int(sample_rate)
    except Exception as exc:  # noqa: BLE001
        raise AudioDecodeError("The uploaded file could not be decoded as audio.") from exc


def preprocess_audio(
    audio: np.ndarray,
    original_sr: int,
    *,
    analysis_sample_rate: int = ANALYSIS_SR,
) -> PreprocessedAudio:
    duration = float(len(audio) / original_sr) if original_sr else 0.0
    samples = np.asarray(audio, dtype=np.float32)
    if original_sr != analysis_sample_rate and original_sr > 0:
        samples = librosa.resample(samples, orig_sr=original_sr, target_sr=analysis_sample_rate)
    sample_rate = analysis_sample_rate

    samples = _remove_dc(samples)
    samples = _highpass(samples, sample_rate)
    raw_rms = _rms(samples)
    raw_peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    noise_floor = _estimate_noise_floor(samples, sample_rate)
    silent = raw_peak <= 1e-6 or raw_rms < ABS_SILENCE_RMS
    low_level, drone_hz, fallback = False, None, None
    if not silent:
        samples = _normalize_peak(samples)
    elif raw_peak > 1e-6 and _has_sustained_level(samples, sample_rate):
        drone = detect_drone(samples, sample_rate)
        samples = _normalize_peak(samples)
        # With nothing left after removal the tone stands alone, so it is kept as a note.
        if drone is not None and _has_sustained_level(drone.residual, sample_rate):
            fallback, drone_hz = samples, drone.fundamental_hz
            samples = _normalize_peak(drone.residual)
        silent, low_level = False, True
    return PreprocessedAudio(
        samples=samples.astype(np.float32),
        sample_rate=sample_rate,
        original_sample_rate=int(original_sr),
        duration=duration,
        rms=raw_rms,
        peak=raw_peak,
        noise_floor=noise_floor,
        silent=silent,
        low_level=low_level,
        drone_hz=drone_hz,
        fallback_samples=fallback,
    )


def _has_sustained_level(audio: np.ndarray, sample_rate: int) -> bool:
    """True when any stretch of the clip is loud enough, however much silence surrounds it."""
    run = 0
    for loud in frame_rms(audio, sample_rate) >= LOW_LEVEL_MIN_RMS:
        run = run + 1 if loud else 0
        if run >= LOW_LEVEL_MIN_FRAMES:
            return True
    return False


def frame_rms(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    rms = librosa.feature.rms(y=audio, frame_length=FRAME_LENGTH, hop_length=HOP_LENGTH)[0]
    return np.asarray(rms, dtype=np.float64)


def _remove_dc(audio: np.ndarray) -> np.ndarray:
    if audio.size == 0:
        return audio
    return (audio - float(np.mean(audio))).astype(np.float32)


def _highpass(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    if audio.size < 16:
        return audio
    nyquist = sample_rate / 2.0
    cutoff = min(HIGHPASS_HZ, nyquist * 0.45)
    sos = butter(3, cutoff, btype="highpass", fs=sample_rate, output="sos")
    return sosfilt(sos, audio).astype(np.float32)


def _normalize_peak(audio: np.ndarray) -> np.ndarray:
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak <= 1e-9:
        return audio
    return (audio / peak * PEAK_TARGET).astype(np.float32)


def _rms(audio: np.ndarray) -> float:
    if audio.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(audio))))


def _estimate_noise_floor(audio: np.ndarray, sample_rate: int) -> float:
    if audio.size == 0:
        return 0.0
    rms = frame_rms(audio, sample_rate)
    if rms.size == 0:
        return _rms(audio)
    quiet = np.percentile(rms, 15)
    return float(max(quiet, 1e-6))
