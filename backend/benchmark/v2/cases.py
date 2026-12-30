"""Case definitions for synthetic-v2. Purely declarative: nothing here touches the transcriber."""

import hashlib
from dataclasses import dataclass, field

import numpy as np

SUITE_SEED = 20261231
LEAD_IN = 0.3
TAIL = 0.3
LEVEL = -20.0  # default note RMS in dBFS

TIMBRES = {
    "hum": (1.0, 0.35, 0.12, 0.05),
    "soft": (1.0, 0.6, 0.35, 0.2, 0.1, 0.05),
    "bright": (0.7, 1.0, 0.7, 0.5, 0.35, 0.25, 0.15, 0.1),
}


def seed_for(case_id: str) -> int:
    return int.from_bytes(hashlib.sha256(f"{SUITE_SEED}:{case_id}".encode()).digest()[:6], "big")


@dataclass
class Case:
    id: str
    category: str
    subcategory: str
    notes: list[dict]
    rate: int = 22050
    timbre: str = "soft"
    noise: str = "white"
    noise_dbfs: float | None = -75.0
    snr_db: float | None = None
    tempo_bpm: float | None = None
    duration: float | None = None
    drift_cents: float = 0.0
    fade: float = 0.03
    extra: dict = field(default_factory=dict)

    @property
    def seed(self) -> int:
        return seed_for(self.id)

    @property
    def length(self) -> float:
        return self.duration if self.duration is not None else round(self.notes[-1]["offset"] + TAIL, 3)


def note(pitch, onset, length, level=LEVEL, **kw) -> dict:
    return {"pitch": float(pitch), "onset": round(onset, 4), "offset": round(onset + length, 4), "level_dbfs": float(level), **kw}


def seq(pitches, length=0.45, gap=0.12, start=LEAD_IN, level=LEVEL, **kw) -> list[dict]:
    n = len(pitches)
    lengths = length if isinstance(length, (list, tuple)) else [length] * n
    gaps = gap if isinstance(gap, (list, tuple)) else [gap] * n
    levels = level if isinstance(level, (list, tuple)) else [level] * n
    out, cursor = [], start
    for p, ln, g, lv in zip(pitches, lengths, gaps, levels):
        out.append(note(p, cursor, ln, lv, **kw))
        cursor = out[-1]["offset"] + g
    return out


def legato(pitches, length=0.45, glide=0.0, start=LEAD_IN) -> list[dict]:
    notes = seq(pitches, length, 0.0, start)
    for a, b in zip(notes, notes[1:]):
        b["legato"] = True
        if glide and a["pitch"] != b["pitch"]:
            mid = (a["pitch"] + b["pitch"]) / 2
            a["glide_out"] = {"pitch": mid, "seconds": glide / 2, "between": True}
            b["glide_in"] = {"pitch": mid, "seconds": glide / 2, "between": True}
    return notes


M1 = [55, 57, 59, 60, 62, 59]
M2 = [60, 64, 62, 65, 64, 60]
M3 = [48, 52, 55, 53, 52, 50]


def shift(m, k):
    return [p + k for p in m]


def _octave():
    c = lambda i, sub, notes, **kw: Case(f"octave_{i}", "octave", sub, notes, **kw)
    return [
        c("up_low", "up", seq([40, 40, 43, 40, 52])),
        c("up_mid", "up", seq([55, 55, 55, 67]), timbre="hum", rate=44100),
        c("up_high", "up", seq([67, 69, 67, 79]), timbre="bright"),
        c("down_low", "down", seq([53, 53, 50, 41]), timbre="bright"),
        c("down_mid", "down", seq([67, 67, 55]), rate=48000),
        c("down_high", "down", seq([81, 81, 79, 69]), timbre="hum"),
        c("alternating", "alternating", seq([50, 62, 50, 62, 50, 62])),
        c("repeated", "repeated", seq([52, 52, 64, 64, 52, 52], 0.35, 0.15)),
        c("short", "short", seq([57, 69, 57, 69, 57], [0.6, 0.15, 0.6, 0.2, 0.6], 0.15)),
        c("two_note", "context", seq([48, 60], 0.7)),
        c("context_wide", "context", seq([60, 62, 64, 72, 60, 48]), timbre="hum"),
        c("context_double", "context", seq([48, 60, 72, 60, 48, 48])),
    ]


def _quiet():
    c = lambda i, sub, notes, **kw: Case(f"quiet_{i}", "quiet", sub, notes, **kw)
    out = [c(f"level_{-lv}", "level", seq(shift(M1, k), level=lv), noise_dbfs=lv - 35, timbre=t)
           for lv, k, t in ((-25, 0, "soft"), (-35, 5, "hum"), (-45, -5, "soft"), (-55, 3, "hum"))]
    for d in (6, 12, 18, 24, 30):
        out.append(c(f"contrast_{d}", "contrast", seq(M2, level=[LEVEL if i % 2 == 0 else LEVEL - d for i in range(6)]), noise_dbfs=-80))
    out.append(c("whole_long", "whole", seq(M3 + M3[::-1], 0.5, level=-42), noise_dbfs=-75, timbre="hum", rate=44100))
    out.append(c("sparse_1", "sparse", [note(60, 9.0, 0.8)], duration=20.0))
    out.append(c("sparse_2", "sparse", [note(55, 2.0, 0.6), note(59, 8.0, 0.6), note(62, 14.0, 0.6)], duration=16.0))
    for snr in (30, 20, 10, 5):
        out.append(c(f"snr_{snr}", "snr", seq(M3), noise="pink", noise_dbfs=LEVEL - snr, snr_db=snr))
    return out


def _negative():
    c = lambda i, noise, lv: Case(f"negative_{i}", "negative", i, [], noise=noise, noise_dbfs=lv, duration=6.0)
    return [c("white", "white", -40), c("pink", "pink", -35), c("brown", "brown", -30), c("hum", "hum", -40),
            c("clicks", "clicks", -40), c("silence", "none", None)]


def _slide():
    c = lambda i, sub, notes, **kw: Case(f"slide_{i}", "slide", sub, notes, **kw)

    def lead(delta, secs, m=M2[:4]):
        return [{**n, "glide_in": {"pitch": n["pitch"] - delta, "seconds": secs}} for n in seq(m, 0.6 + secs)]

    def tail(delta, secs, m=M1[:4]):
        return [{**n, "glide_out": {"pitch": n["pitch"] + delta, "seconds": secs}} for n in seq(m, 0.6 + secs)]

    return [
        c("in_up_fast", "in", lead(3, 0.08)),
        c("in_up_mid", "in", lead(4, 0.25), timbre="hum"),
        c("in_up_slow", "in", lead(7, 0.8)),
        c("in_down_fast", "in", lead(-3, 0.1)),
        c("in_down_mid", "in", lead(-5, 0.3), rate=44100),
        c("out_down_mid", "out", tail(-4, 0.3)),
        c("out_down_slow", "out", tail(-6, 0.7), timbre="hum"),
        c("out_up_fast", "out", tail(3, 0.12)),
        c("between_fast", "between", legato([55, 59, 62, 57], 0.6, 0.1)),
        c("between_mid", "between", legato([60, 67, 62, 65], 0.8, 0.3)),
        c("between_slow", "between", legato([52, 59, 55], 1.2, 0.6), timbre="bright"),
        c("chromatic_up", "chromatic", legato(range(60, 67), 0.2)),
        c("chromatic_down", "chromatic", legato(range(62, 55, -1), 0.15)),
        c("chromatic_detached", "chromatic", seq(range(55, 62), 0.25, 0.1)),
    ]


def _expression():
    c = lambda i, sub, notes, **kw: Case(f"expression_{i}", "expression", sub, notes, **kw)
    vib = lambda r, d, m=(57, 60, 64): seq(m, 1.5, 0.15, vibrato={"rate_hz": r, "depth_cents": d})
    dyn = lambda pts, m=(55, 60), ln=4.0: seq(m, ln, 0.2, level=-18, dynamics=[list(p) for p in pts])
    return [
        c("vib_4hz_40", "vibrato", vib(4.0, 40)),
        c("vib_5hz_80", "vibrato", vib(5.0, 80, (50, 53, 57)), timbre="hum"),
        c("vib_5_5hz_20", "vibrato", vib(5.5, 20)),
        c("vib_6hz_60", "vibrato", vib(6.0, 60, (64, 67, 69)), rate=48000),
        c("vib_6_5hz_120", "vibrato", vib(6.5, 120)),
        c("vib_8hz_50", "vibrato", vib(8.0, 50), timbre="bright"),
        c("vib_offcentre", "vibrato", vib(5.5, 50, (57.3, 60.3, 63.7))),
        c("drift_light", "drift", seq(M1[:4], 1.2), drift_cents=10),
        c("drift_heavy", "drift", seq(M3[:4], 1.5), drift_cents=25, timbre="hum"),
        c("crescendo", "dynamics", dyn([(0, -20), (1, 0)])),
        c("diminuendo", "dynamics", dyn([(0, 0), (1, -20)])),
        c("swell", "dynamics", dyn([(0, -15), (0.3, 0), (0.6, -12), (0.85, -3), (1, -15)], (59,), 8.0)),
    ]


def _timing():
    c = lambda i, sub, notes, **kw: Case(f"timing_{i}", "timing", sub, notes, **kw)
    rng = np.random.default_rng(seed_for("timing_layout"))
    mel = M1 + M2
    out = [
        c("uneven", "uneven", seq(mel, 0.3, [round(float(g), 3) for g in rng.uniform(0.08, 0.7, 12)])),
        c("mixed", "mixed", seq(mel, [0.15, 0.9, 0.25, 0.5, 0.18, 1.2, 0.3, 0.2, 0.7, 0.4, 0.16, 0.8])),
        c("legato", "legato", legato(M2, 0.4)),
        c("legato_mixed", "legato", legato(M3, [0.3, 0.6, 0.25, 0.45, 0.7, 0.5]), timbre="hum"),
        c("pauses_40", "pauses", seq(M2, 0.4, 0.04)),
        c("pauses_80", "pauses", seq(M1, 0.4, 0.08)),
        c("repeated", "repeated", seq([60, 60, 60, 64, 64, 64], 0.35, [0.15, 0.1, 0.2, 0.07, 0.12, 0.1])),
        c("offgrid", "offgrid", seq(mel, 0.37, 0.113, start=0.337)),
    ]
    for bpm in (60, 96, 132, 160):
        beat = 60 / bpm
        pattern = [1, 0.5, 0.5, 1.5, 0.5, 1, 0.75, 0.25, 1, 2]
        r = np.random.default_rng(seed_for(f"tempo{bpm}"))
        notes, cursor = [], LEAD_IN
        for p, b in zip(mel, pattern):
            span = b * beat
            jitter = float(r.uniform(-0.012, 0.012))
            notes.append(note(p, cursor + jitter, span * 0.8))
            cursor += span
        out.append(c(f"tempo_{bpm}", "tempo", notes, tempo_bpm=bpm, rate=44100 if bpm == 96 else 22050))
    return out


def _phrases(case_id, total, rest, sustain=False, base=52):
    rng = np.random.default_rng(seed_for(case_id))
    scale = [0, 2, 4, 5, 7, 9, 11, 12]
    notes, cursor, deg = [], 0.5, 2
    while True:
        count = int(rng.integers(4, 9))
        for k in range(count):
            deg = int(np.clip(deg + rng.choice([-2, -1, -1, 0, 1, 1, 2]), 0, 7))
            ln = float(rng.choice([0.3, 0.4, 0.5, 0.7]))
            if sustain and k == count - 1:
                ln = 3.0
            if cursor + ln > total - 0.4:
                return notes
            notes.append(note(base + scale[deg], cursor, ln, LEVEL - float(rng.integers(0, 7))))
            cursor = notes[-1]["offset"] + 0.12
        cursor += rest


def _long():
    def c(i, sub, total, rest, **kw):
        cid = f"long_{i}"
        return Case(cid, "long", sub, _phrases(cid, total, rest, **kw), duration=float(total))

    return [c("10s", "phrases", 10, 0.6), c("10s_sustain", "sustain", 10, 0.8, sustain=True, base=60),
            c("30s", "phrases", 30, 1.0), c("30s_sustain", "sustain", 30, 3.0, sustain=True, base=48),
            c("60s", "phrases", 60, 1.2, base=57), c("60s_sustain", "sustain", 60, 5.0, sustain=True)]


def all_cases() -> list[Case]:
    return [*_octave(), *_quiet(), *_negative(), *_slide(), *_expression(), *_timing(), *_long()]
