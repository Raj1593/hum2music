"""Case definitions for the P1.5 expressive suite. Nothing here touches the transcriber."""

from benchmark.v2.cases import LEAD_IN, Case, legato, note, seq

SUITE_NAME = "synthetic-p15.1"
SUITE_SEED = 20261231


def _slide():
    c = lambda i, sub, notes, **kw: Case(f"p15_slide_{i}", "slide", sub, notes, **kw)

    def lead(delta, secs):
        return [{**n, "glide_in": {"pitch": n["pitch"] - delta, "seconds": secs}} for n in seq([60, 64, 62, 65], 0.55 + secs)]

    def tail(delta, secs):
        return [{**n, "glide_out": {"pitch": n["pitch"] + delta, "seconds": secs}} for n in seq([55, 57, 59, 60], 0.55 + secs)]

    return [
        c("in_short", "in", lead(3, 0.10)),
        c("in_long", "in", lead(6, 0.55), timbre="hum"),
        c("out_long", "out", tail(-5, 0.50)),
        c("between", "between", legato([60, 67, 62, 65], 0.7, 0.28)),
        c("quiet", "quiet", [{**n, "glide_in": {"pitch": n["pitch"] - 4, "seconds": 0.25}} for n in seq([55, 59, 62], 0.8, level=-42)],
          noise_dbfs=-75),
    ]


def _vibrato():
    c = lambda i, notes, **kw: Case(f"p15_vib_{i}", "expression", "vibrato", notes, **kw)
    vib = lambda r, d, m=(57, 60, 64): seq(m, 1.4, 0.15, vibrato={"rate_hz": r, "depth_cents": d})
    delayed = vib(5.5, 60)
    for n in delayed:
        n["vibrato_delay"] = 0.35
    return [
        c("narrow", vib(5.0, 35)),
        c("wide", vib(6.0, 110), timbre="hum"),
        c("delayed", delayed),
    ]


def _bend():
    c = lambda i, notes, **kw: Case(f"p15_bend_{i}", "expression", "bend", notes, **kw)
    rise = seq([60, 64, 62], 1.2, 0.18)
    for n in rise:
        n["bend"] = {"cents": 40, "start": 0.35, "rise": 0.18, "hold": 0.25, "fall": 0.0}
    back = seq([55, 59], 1.4, 0.2)
    for n in back:
        n["bend"] = {"cents": 90, "start": 0.30, "rise": 0.16, "hold": 0.20, "fall": 0.22}
    return [c("rise_hold", rise), c("rise_return", back, timbre="hum")]


def _transition():
    c = lambda i, notes, **kw: Case(f"p15_step_{i}", "timing", "transition", notes, **kw)
    return [
        c("legato", legato([60, 62, 64, 65, 64, 62], 0.35)),
        c("scale", seq([55, 57, 59, 60, 62, 60, 59], 0.28, 0.08)),
        c("repeat", seq([60, 60, 62, 62], 0.4, 0.09)),
    ]


def _control():
    return [
        Case("p15_steady", "expression", "steady", seq([57, 60, 64], 1.2, 0.15)),
        Case("p15_silence", "negative", "silence", [], noise="none", noise_dbfs=None, duration=4.0),
    ]


def all_cases() -> list[Case]:
    return [*_slide(), *_vibrato(), *_bend(), *_transition(), *_control()]
