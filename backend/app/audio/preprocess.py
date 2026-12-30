from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

logger = logging.getLogger(__name__)

ANALYSIS_SR = 22050
HIGHPASS_HZ = 65.0
PEAK_TARGET = 0.89
ABS_SILENCE_RMS = 0.008
FRAME_LENGTH = 2048
HOP_LENGTH = 256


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
    if not silent:
        samples = _normalize_peak(samples)
    return PreprocessedAudio(
        samples=samples.astype(np.float32),
        sample_rate=sample_rate,
        original_sample_rate=int(original_sr),
        duration=duration,
        rms=raw_rms,
        peak=raw_peak,
        noise_floor=noise_floor,
        silent=silent,
    )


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
