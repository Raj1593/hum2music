"""Checks on uploaded audio that run before the audio is decoded or stored."""

import io
import math
from dataclasses import dataclass
from typing import Any

import soundfile as sf

from app.audio.preprocess import AudioDecodeError, AudioValidationError

MIN_SAMPLE_RATE = 4000
MAX_SAMPLE_RATE = 384_000
MAX_CHANNELS = 8
# Bounds decoded memory (float32 samples) independently of the compressed upload size.
MAX_DECODED_SAMPLES = 64_000_000
# Header durations of these formats can be estimates; the exact check still runs after decoding.
ESTIMATED_FORMATS = {"MP3", "OGG"}
ESTIMATE_TOLERANCE_SECONDS = 1.0
LOSSLESS_FORMATS = {"WAV", "WAVEX", "RF64", "W64", "AIFF", "CAF", "AU"}

ANALYSIS_SUFFIXES = {
    "wav": ".wav",
    "w64": ".w64",
    "flac": ".flac",
    "ogg": ".ogg",
    "mp3": ".mp3",
    "aiff": ".aiff",
    "caf": ".caf",
    "au": ".au",
}


def _is_mpeg_frame(data: bytes, offset: int) -> bool:
    if len(data) < offset + 4 or data[offset] != 0xFF or data[offset + 1] & 0xE0 != 0xE0:
        return False
    version = (data[offset + 1] >> 3) & 0x03
    layer = (data[offset + 1] >> 1) & 0x03
    bitrate = data[offset + 2] >> 4
    rate = (data[offset + 2] >> 2) & 0x03
    return version != 1 and layer != 0 and bitrate != 0x0F and rate != 0x03


def _is_adts_frame(data: bytes, offset: int) -> bool:
    if len(data) < offset + 7 or data[offset] != 0xFF or data[offset + 1] & 0xF6 != 0xF0:
        return False
    return (data[offset + 2] >> 2) & 0x0F < 13


def detect_container(data: bytes) -> str | None:
    """Identify an audio container from its leading bytes."""
    head = data[:12]
    if head[:4] in (b"RIFF", b"RF64", b"BW64") and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"riff" and data[4:16] == b"\x2e\x91\xcf\x11\xa5\xd6\x28\xdb\x04\xc1\x00\x00":
        return "w64"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:4] == b"OggS":
        return "ogg"
    if head[:4] == b"\x1a\x45\xdf\xa3" and (b"webm" in data[:64] or b"matroska" in data[:64]):
        return "webm"
    if head[4:8] == b"ftyp":
        return "mp4"
    if head[:4] == b"FORM" and head[8:12] in (b"AIFF", b"AIFC"):
        return "aiff"
    if head[:4] == b"caff":
        return "caf"
    if head[:4] == b".snd":
        return "au"
    if head[:4] == b"ADIF":
        return "aac"
    if head[:5] == b"#!AMR":
        return "amr"

    offset = 0
    if head[:3] == b"ID3" and len(data) >= 10 and all(byte < 0x80 for byte in data[6:10]):
        size = (data[6] << 21) | (data[7] << 14) | (data[8] << 7) | data[9]
        offset = 10 + size + (10 if data[5] & 0x10 else 0)
        if offset >= len(data):
            return None
        if data[offset : offset + 4] == b"fLaC":
            return "flac"
        # Some encoders leave padding between the tag and the first frame.
        limit = min(len(data) - 4, offset + 64 * 1024)
        for position in range(offset, max(offset, limit) + 1):
            if data[position] == 0xFF:
                if _is_mpeg_frame(data, position):
                    return "mp3"
                if _is_adts_frame(data, position):
                    return "aac"
        return None
    if _is_mpeg_frame(data, 0):
        return "mp3"
    if _is_adts_frame(data, 0):
        return "aac"
    return None


@dataclass(frozen=True)
class AudioHeader:
    container: str
    suffix: str
    sample_rate: int
    channels: int
    duration: float


def _too_long(duration: float, limit: float) -> AudioValidationError:
    return AudioValidationError(f"Audio is too long ({duration:.2f}s). Maximum duration is {limit:.0f}s.")


def inspect_for_analysis(data: bytes, *, max_duration_seconds: float) -> AudioHeader:
    """Validate content and header metadata without decoding the whole upload."""
    container = detect_container(data)
    if container is None:
        raise AudioDecodeError("The uploaded file could not be decoded as audio.")
    if container not in ANALYSIS_SUFFIXES:
        raise AudioValidationError("Unsupported audio format. Upload a WAV file.")

    try:
        handle = sf.SoundFile(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        raise AudioDecodeError("The uploaded file could not be decoded as audio.") from exc

    with handle:
        rate, channels, frames, kind = handle.samplerate, handle.channels, handle.frames, handle.format
        if not MIN_SAMPLE_RATE <= rate <= MAX_SAMPLE_RATE:
            raise AudioValidationError(f"Unsupported audio sample rate ({rate} Hz).")
        if not 1 <= channels <= MAX_CHANNELS:
            raise AudioValidationError(f"Unsupported audio channel count ({channels}).")

        duration = frames / rate
        tolerance = ESTIMATE_TOLERANCE_SECONDS if kind in ESTIMATED_FORMATS else 0.0
        if duration > max_duration_seconds + tolerance:
            raise _too_long(duration, max_duration_seconds)
        if frames * channels > MAX_DECODED_SAMPLES:
            raise AudioValidationError("Audio is too large to analyse. Use a lower sample rate or fewer channels.")

        if kind not in LOSSLESS_FORMATS:
            # Compressed headers can understate length, so count frames in bounded blocks.
            counted = 0
            try:
                for block in handle.blocks(blocksize=65536, dtype="float32", always_2d=True):
                    counted += len(block)
                    if counted / rate > max_duration_seconds:
                        raise _too_long(counted / rate, max_duration_seconds)
                    if counted * channels > MAX_DECODED_SAMPLES:
                        raise AudioValidationError(
                            "Audio is too large to analyse. Use a lower sample rate or fewer channels."
                        )
            except AudioValidationError:
                raise
            except Exception as exc:  # noqa: BLE001
                raise AudioDecodeError("The uploaded file could not be decoded as audio.") from exc

    return AudioHeader(container, ANALYSIS_SUFFIXES[container], rate, channels, duration)


def check_take_content(data: bytes) -> None:
    """Raise ValueError when stored-take bytes are not a recognised audio container."""
    container = detect_container(data)
    if container is None:
        raise ValueError("The uploaded file is not a supported audio format.")
    if container == "wav" and data[:4] == b"RIFF":
        _check_wav_chunks(data)


def _check_wav_chunks(data: bytes) -> None:
    """Require a plausible fmt chunk. Walks chunks so unusual but valid WAV encodings still pass."""
    offset = 12
    while offset + 8 <= len(data):
        chunk = data[offset : offset + 4]
        size = int.from_bytes(data[offset + 4 : offset + 8], "little")
        if chunk == b"fmt ":
            body = data[offset + 8 : offset + 24]
            if size < 14 or len(body) < 14:
                break
            channels = int.from_bytes(body[2:4], "little")
            rate = int.from_bytes(body[4:8], "little")
            if channels < 1 or rate < 1:
                break
            return
        offset += 8 + size + (size & 1)
    try:
        sf.info(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        raise ValueError("The WAV file has an invalid header.") from exc


def check_take_metadata(meta: dict[str, Any]) -> None:
    """Raise ValueError when numeric take metadata is malformed. Zero is valid for undecoded takes."""
    for field in ("duration", "sampleRate", "startStep"):
        value = meta.get(field)
        if value is None:
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"Invalid recording metadata: {field} must be a number.")
        try:
            valid = math.isfinite(value) and value >= 0
        except OverflowError:
            valid = False
        if not valid:
            raise ValueError(f"Invalid recording metadata: {field} must be zero or greater.")
