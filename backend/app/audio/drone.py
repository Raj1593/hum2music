"""Detection of steady background drones and their removal from an analysis copy.

A drone is a narrow spectral line that holds one frequency, amplitude and phase from the first
moment of a clip to the last. Notes with an onset, a release or audible drift fail these checks.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import median_filter

MIN_SECONDS = 2.0
BLOCK_SECONDS = 0.5
SEARCH_MIN_HZ = 66.0
SEARCH_MAX_HZ = 2000.0
FAMILY_MIN_HZ = 45.0
MAX_LINES = 8
MAX_HARMONICS = 8
PROMINENCE_DB = 15.0
BACKGROUND_BINS = 51

BAND_HZ = 8.0
WINDOW_SECONDS = 0.1
EDGE_GUARD_SECONDS = 0.018
AGREE_TOLERANCE = 0.35
EDGE_LEVEL_DB = 3.0
EDGE_PHASE_DEG = 20.0
MAX_JITTER_DEG = 8.0
MIN_AGREEMENT = 0.3
MIN_CANCELLATION_DB = 20.0
FULL_AGREEMENT = 0.8
PARTIAL_MAX_JITTER_DEG = 5.0
FIT_CHUNK = 16384  # samples


@dataclass(frozen=True)
class DroneModel:
    fundamental_hz: float
    lines_hz: tuple[float, ...]
    edge_level_db: float
    jitter_deg: float
    agreement: float
    cancellation_db: float
    residual: np.ndarray  # a new array; the input is never modified


@dataclass(frozen=True)
class _Line:
    hz: float
    coef: complex
    times: np.ndarray
    keep: np.ndarray
    edge_db: float
    edge_phase: float
    jitter: float
    agreement: float
    cancellation: float

    @property
    def steady(self) -> bool:
        return (
            abs(self.edge_db) <= EDGE_LEVEL_DB
            and self.edge_phase <= EDGE_PHASE_DEG
            and self.jitter <= MAX_JITTER_DEG
            and self.agreement >= MIN_AGREEMENT
        )


def _db(ratio: float) -> float:
    return float(20 * np.log10(max(ratio, 1e-6)))


def _median_complex(values: np.ndarray) -> complex:
    return complex(np.median(values.real), np.median(values.imag))


class _Spectrum:
    def __init__(self, x: np.ndarray, rate: int):
        self.n, self.rate = len(x), rate
        self.spectrum = np.fft.rfft(x)
        self.freqs = np.fft.rfftfreq(self.n, 1 / rate)
        self.magnitude = np.abs(np.fft.rfft(x * np.hanning(self.n)))
        self.step = max(1, rate // 441)
        self.times = np.arange(0, self.n, self.step) / rate
        self.hop = self.step / rate

    def baseband(self, hz: float) -> np.ndarray:
        """Complex envelope of a narrow band around hz, shifted to 0 Hz."""
        z = np.zeros(self.n, dtype=complex)
        sel = np.abs(self.freqs - hz) <= BAND_HZ
        z[: self.freqs.size][sel] = 2 * self.spectrum[sel]
        return np.fft.ifft(z)[:: self.step] * np.exp(-2j * np.pi * hz * self.times)


def _candidates(x: np.ndarray, rate: int) -> list[float]:
    size = int(BLOCK_SECONDS * rate)
    count = len(x) // size
    blocks = x[: count * size].reshape(count, size) * np.hanning(size)
    levels = 20 * np.log10(np.maximum(np.abs(np.fft.rfft(blocks, axis=1)), 1e-12))
    # Anchoring on the edges keeps a line visible when melody crosses it mid-clip.
    edges = np.minimum(levels[0], levels[-1])
    background = median_filter(edges, BACKGROUND_BINS)
    low = np.minimum(edges, np.percentile(levels, 20, axis=0))
    bin_hz = rate / size
    first, last = int(np.ceil(SEARCH_MIN_HZ / bin_hz)), min(int(SEARCH_MAX_HZ / bin_hz), low.size - 1)
    found = [
        (low[k] - background[k], k * bin_hz)
        for k in range(first, last)
        if low[k] >= low[k - 1] and low[k] > low[k + 1] and low[k] - background[k] >= PROMINENCE_DB
    ]
    return [hz for _, hz in sorted(found, reverse=True)[:MAX_LINES]]


def _fit(spec: _Spectrum, approx: float) -> _Line | None:
    near = np.flatnonzero(np.abs(spec.freqs - approx) <= 3)
    if near.size == 0:
        return None
    f0 = float(spec.freqs[near[np.argmax(spec.magnitude[near])]])
    z = spec.baseband(f0)
    width = int(round(WINDOW_SECONDS / spec.hop))
    guard = int(round(EDGE_GUARD_SECONDS / spec.hop))
    last = len(z) - guard - width
    starts = list(range(guard, last + 1, width))
    if starts[-1] != last:
        starts.append(last)
    times = np.array([spec.times[i : i + width].mean() for i in starts])
    windows = np.array([z[i : i + width].mean() for i in starts])

    grid = np.linspace(-1.5, 1.5, int(12 * spec.n / spec.rate) + 1)
    trial = np.exp(-2j * np.pi * np.outer(grid, times)) * windows
    centre = np.median(trial.real, axis=1) + 1j * np.median(trial.imag, axis=1)
    score = np.minimum((trial[:, 0] * np.conj(centre)).real, (trial[:, -1] * np.conj(centre)).real)
    offset = float(grid[np.argmax(score + 1e-3 * np.abs(trial.sum(axis=1)))])

    keep = np.ones(len(windows), dtype=bool)
    for _ in range(4):
        u = windows * np.exp(-2j * np.pi * offset * times)
        coef = _median_complex(u[keep])
        if abs(coef) <= 1e-12:
            return None
        keep = np.abs(u - coef) / abs(coef) < AGREE_TOLERANCE
        keep[0] = keep[-1] = True
        if keep.sum() < 4:
            break
        phase = np.unwrap(np.angle(u[keep] / coef))
        offset += float(np.polyfit(times[keep], phase, 1)[0]) / (2 * np.pi)

    u = windows * np.exp(-2j * np.pi * offset * times)
    coef = _median_complex(u[keep])
    if abs(coef) <= 1e-12:
        return None
    ratio = u / coef
    ends = ratio[[0, -1]]
    edge = ends[np.argmin(ends.real)].real

    shifted = z * np.exp(-2j * np.pi * offset * spec.times)
    span = 2 * width
    probes = (shifted[guard : guard + span].mean(), shifted[-guard - span : -guard].mean())
    cancellation = min(_db(abs(p) / (abs(p - coef) + 1e-15)) for p in probes)

    return _Line(
        hz=f0 + offset,
        coef=coef,
        times=times,
        keep=keep,
        edge_db=_db(edge),
        edge_phase=float(np.max(np.abs(np.degrees(np.angle(ends))))),
        jitter=float(np.sqrt(np.mean(np.degrees(np.angle(ratio[keep])) ** 2))),
        agreement=float(np.mean(np.abs(ratio - 1) < AGREE_TOLERANCE)),
        cancellation=cancellation,
    )


def _confirmed(spec: _Spectrum, approx: float) -> _Line | None:
    line = _fit(spec, approx)
    return line if line is not None and line.steady else None


def detect_drone(audio: np.ndarray, sample_rate: int) -> DroneModel | None:
    """Return a drone model with a cleaned copy of the audio, or None when removal is unsafe."""
    if len(audio) < MIN_SECONDS * sample_rate:
        return None
    x = np.array(audio, dtype=np.float64)
    candidates = _candidates(x, sample_rate)
    if not candidates:
        return None
    spec = _Spectrum(x, sample_rate)
    lines = sorted((ln for ln in (_confirmed(spec, c) for c in candidates) if ln), key=lambda ln: ln.hz)
    if not lines:
        return None

    # The lowest visible line may be a harmonic of mains hum or of a masked fundamental.
    lowest = lines[0]
    for divisor in (3, 2):
        guess = lowest.hz / divisor
        if guess < FAMILY_MIN_HZ:
            continue
        below = _confirmed(spec, guess)
        if below and abs(below.coef) > 0.1 * abs(lowest.coef) and below.cancellation >= MIN_CANCELLATION_DB:
            lines.insert(0, below)
            break

    base = lines[0]
    if base.cancellation < MIN_CANCELLATION_DB:
        return None

    def harmonic(hz: float) -> bool:
        k = round(hz / base.hz)
        return k >= 1 and abs(hz - k * base.hz) < 1.0

    family = [ln for ln in lines if harmonic(ln.hz)]
    # A lone, partly consistent line is more likely a drifting held note than a masked drone.
    if len(family) == 1 and base.agreement < FULL_AGREEMENT and base.jitter > PARTIAL_MAX_JITTER_DEG:
        return None
    clean = np.all([ln.keep for ln in family], axis=0)
    if clean.sum() < 4:
        clean = base.keep

    freqs = [ln.hz for ln in family]
    for k in range(2, MAX_HARMONICS + 1):
        hz = base.hz * k
        if hz <= min(SEARCH_MAX_HZ, 0.45 * sample_rate) and min(abs(hz - f) for f in freqs) > 3:
            freqs.append(hz)

    # Fit amplitudes only where the drone is exposed, so overlapping notes are left intact.
    half = int(WINDOW_SECONDS * sample_rate / 2)
    mask = np.zeros(len(x), dtype=bool)
    for t in base.times[clean]:
        centre = int(t * sample_rate)
        mask[max(0, centre - half) : centre + half] = True
    # Accumulate the least-squares problem in chunks; the full basis would be hundreds of MB.
    chunks = [slice(i, min(i + FIT_CHUNK, len(x))) for i in range(0, len(x), FIT_CHUNK)]

    def basis(chunk: slice) -> np.ndarray:
        t = np.arange(chunk.start, chunk.stop) / sample_rate
        return np.stack([fn(2 * np.pi * f * t) for f in freqs for fn in (np.sin, np.cos)], axis=1)

    size = 2 * len(freqs)
    gram, proj = np.zeros((size, size)), np.zeros(size)
    for chunk in chunks:
        used = mask[chunk]
        if used.any():
            rows = basis(chunk)[used]
            gram += rows.T @ rows
            proj += rows.T @ x[chunk][used]
    beta = np.linalg.lstsq(gram, proj, rcond=None)[0]
    residual = np.empty(len(x), dtype=np.float32)
    for chunk in chunks:
        residual[chunk] = x[chunk] - basis(chunk) @ beta

    return DroneModel(
        fundamental_hz=base.hz,
        lines_hz=tuple(ln.hz for ln in family),
        edge_level_db=base.edge_db,
        jitter_deg=base.jitter,
        agreement=base.agreement,
        cancellation_db=base.cancellation,
        residual=residual,
    )
