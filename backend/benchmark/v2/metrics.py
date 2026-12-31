"""Extended metrics. Definitions and matching rules are documented in benchmark/V2.md."""

import warnings

import mir_eval
import numpy as np
from scipy.stats import spearmanr

from benchmark.dataset import Note as V1Note
from benchmark.metrics import score as v1_score
from benchmark.v2.adapter import Estimate
from benchmark.v2.schema import CURVE_HOP
from benchmark.v2.synth import note_pitch

MATCH_ONSET = 0.10
MATCH_PITCH = 50.0
OCTAVE_TOL = 50.0
FINE_TOL = 25.0
ABS_BANDS = (("-inf..-50", -np.inf, -50), ("-50..-40", -50, -40), ("-40..-30", -40, -30), ("-30..-20", -30, -20), ("-20..0", -20, np.inf))
REL_BANDS = (("0..-6", -6, np.inf), ("-6..-12", -12, -6), ("-12..-18", -18, -12), ("-18..-24", -24, -18), ("<-24", -np.inf, -24))

# metric -> capability it needs from the transcriber
REQUIRES = {
    "pitch_error_median_abs_cents": "midi_float", "pitch_error_mean_signed_cents": "midi_float",
    "pitch_pairs_without_float": "midi_float", "pitch_accuracy_25c": "midi_float",
    "dynamics_spearman": "velocity",
    "slide_precision": "slides", "slide_recall": "slides", "slide_f1": "slides",
    "vibrato_precision": "vibrato", "vibrato_recall": "vibrato", "vibrato_f1": "vibrato",
    "vibrato_rate_error_hz": "vibrato", "vibrato_depth_rel_error": "vibrato",
    "contour_error_median_abs_cents": "contour",
}


def ok(v):
    return {"status": "ok", "value": round(float(v), 4) if not isinstance(v, (int, np.integer)) else int(v)}


def undefined(reason="no applicable data"):
    return {"status": "undefined", "value": None, "reason": reason}


def unsupported(cap):
    return {"status": "not_supported", "value": None, "reason": f"transcriber does not output {cap}"}


def val(v, reason="no applicable data"):
    return undefined(reason) if v is None or not np.isfinite(v) else ok(v)


def hz(midi):
    return 440.0 * 2.0 ** ((np.asarray(midi, dtype=float) - 69.0) / 12.0)


def _iv(notes):
    return np.array([[n.onset, n.offset] for n in notes], dtype=float).reshape(-1, 2)


def onset_pairs(ref, est):
    """Pitch-independent one-to-one pairing by onset."""
    if not ref or not est:
        return []
    return [(int(i), int(j)) for i, j in mir_eval.transcription.match_note_onsets(_iv(ref), _iv(est), onset_tolerance=MATCH_ONSET)]


def matched_pairs(ref, est, onset=MATCH_ONSET):
    """One-to-one pairing by onset and integer pitch, ignoring offsets."""
    if not ref or not est:
        return []
    return [(int(i), int(j)) for i, j in mir_eval.transcription.match_notes(
        _iv(ref), hz([n.pitch for n in ref]), _iv(est), hz([n.pitch for n in est]),
        onset_tolerance=onset, pitch_tolerance=MATCH_PITCH, offset_ratio=None)]


def legacy(ref, est, duration):
    if not ref:
        return None
    r = [V1Note(n.pitch, n.onset, n.offset, None, n.glide_in.pitch if n.glide_in else None, n.glide_in.seconds if n.glide_in else 0.0) for n in ref]
    return {k: round(v, 4) for k, v in v1_score(r, [V1Note(n.pitch, n.onset, n.offset) for n in est], duration).items()}


def reference_curve(ref, curves, duration):
    if curves is not None:
        return np.arange(len(curves.midi)) * curves.hop, curves.midi
    times = np.arange(int(np.ceil(duration / CURVE_HOP - 1e-9))) * CURVE_HOP
    out = np.full(times.size, np.nan)
    for n in ref:
        d = {"pitch": n.pitch, "onset": n.onset, "offset": n.offset}
        for k in ("glide_in", "glide_out"):
            if g := getattr(n, k):
                d[k] = {"pitch": g.pitch, "seconds": g.seconds}
        if n.vibrato:
            d["vibrato"] = {"rate_hz": n.vibrato.rate_hz, "depth_cents": n.vibrato.depth_cents}
        m = (times >= n.onset) & (times < n.offset)
        out[m] = note_pitch(d, times[m] - n.onset)
    return times, out


def _contour_at(n, times):
    hop, curve = n.contour
    curve = np.asarray(curve, dtype=float)
    idx = np.clip(np.floor((times - n.onset) / hop + 0.5).astype(int), 0, len(curve) - 1)
    return curve[idx]


def estimate_curve(est, times, use_float=True):
    out = np.full(times.size, np.nan)
    for n in est:
        m = (times >= n.onset) & (times < n.offset)
        out[m] = (n.midi_float if n.midi_float is not None else np.nan) if use_float else n.pitch
    return out


def _hz0(midi):
    return np.where(np.isfinite(midi), hz(np.nan_to_num(midi)), 0.0)


def frame_scores(times, ref_c, est_c):
    """(raw pitch accuracy at 25 cents, voicing false alarm); None where undefined."""
    r, e = _hz0(ref_c), _hz0(est_c)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        rv, rc, ev, ec = mir_eval.melody.to_cent_voicing(times, r, times, e)
        rpa = float(mir_eval.melody.raw_pitch_accuracy(rv, rc, ev, ec, cent_tolerance=FINE_TOL)) if rv.any() else None
        vfa = float(mir_eval.melody.voicing_false_alarm(rv, ev)) if (~rv.astype(bool)).any() else None
    return rpa, vfa


def _vibrato_counts(ref, est, matched):
    """True positives need a matched note pair where both sides carry vibrato. Misses and extras count."""
    matched_ref = {i for i, _ in matched}
    matched_est = {j for _, j in matched}
    tp = sum(1 for i, j in matched if ref[i].vibrato and est[j].vibrato)
    fn = sum(1 for i, j in matched if ref[i].vibrato and not est[j].vibrato)
    fp = sum(1 for i, j in matched if est[j].vibrato and not ref[i].vibrato)
    fn += sum(1 for i, note in enumerate(ref) if note.vibrato and i not in matched_ref)
    fp += sum(1 for j, note in enumerate(est) if note.vibrato and j not in matched_est)
    return tp, tp + fp, tp + fn


def ref_glides(ref):
    """{note index: set of (position, direction)}. A between-note glide counts once, on the earlier note."""
    out = {}
    for i, n in enumerate(ref):
        ev = set()
        if n.glide_in and not n.glide_in.between:
            ev.add(("in", int(np.sign(n.pitch - n.glide_in.pitch))))
        if n.glide_out:
            ev.add(("between" if n.glide_out.between else "out", int(np.sign(n.glide_out.pitch - n.pitch))))
        if ev:
            out[i] = ev
    return out


def _prf(tp, n_est, n_ref):
    if n_est == 0 and n_ref == 0:
        return None, None, None
    p = tp / n_est if n_est else None
    r = tp / n_ref if n_ref else None
    return p, r, 2 * tp / (n_est + n_ref)


def raw_stats(ref, estimate: Estimate, duration, curves=None) -> dict:
    """Per-clip values plus the counts needed for pooled aggregation."""
    est = list(estimate.notes)
    ref = list(ref)
    pairs = onset_pairs(ref, est)
    matched = matched_pairs(ref, est)
    s = {"duration": duration, "n_ref": len(ref), "n_est": len(est), "supports": sorted(estimate.supports)}

    s["pitch_pairs"] = len(pairs)
    s["unmatched_reference_notes"] = len(ref) - len(pairs)
    s["unmatched_estimated_notes"] = len(est) - len(pairs)
    diffs = [100 * (est[j].pitch - ref[i].pitch) for i, j in pairs]
    s["octave_errors"] = sum(any(abs(abs(d) - o) <= OCTAVE_TOL for o in (1200, 2400)) for d in diffs)
    errs = [100 * (est[j].midi_float - ref[i].pitch) for i, j in pairs if est[j].midi_float is not None]
    s["pitch_pairs_without_float"] = len(pairs) - len(errs)
    s["pitch_error_median_abs_cents"] = float(np.median(np.abs(errs))) if errs else None
    s["pitch_error_mean_signed_cents"] = float(np.mean(errs)) if errs else None

    s["false_notes"] = sum(not any(e.onset < r.offset and r.onset < e.offset for r in ref) for e in est)
    s["unmatched_notes"] = len(est) - len(matched)

    times, rc = reference_curve(ref, curves, duration)
    s["vfa"] = frame_scores(times, rc, estimate_curve(est, times, False))[1]
    missing_float = any(e.midi_float is None for e in est)
    s["rpa25"] = None if missing_float else frame_scores(times, rc, estimate_curve(est, times))[0]

    s["on_err"] = [1000 * (est[j].onset - ref[i].onset) for i, j in matched]
    s["off_err"] = [1000 * (est[j].offset - ref[i].offset) for i, j in matched]
    onsets = [ref[i].onset for i, _ in matched]
    s["drift"] = float(np.polyfit(onsets, s["on_err"], 1)[0] * 60) if len(onsets) >= 5 and np.ptp(onsets) >= 8 else None

    hit = {i for i, _ in matched_pairs(ref, est, 0.05)}
    levels = [(n.level_dbfs, i in hit) for i, n in enumerate(ref) if n.level_dbfs is not None]
    top = max((lv for lv, _ in levels), default=0)
    s["levels"] = [(lv, lv - top, h) for lv, h in levels]

    s["spearman"] = None
    lv = [(ref[i].level_dbfs, est[j].velocity) for i, j in matched if ref[i].level_dbfs is not None and est[j].velocity is not None]
    if len(lv) >= 3 and np.ptp([a for a, _ in lv]) > 0 and np.ptp([b for _, b in lv]) > 0:
        s["spearman"] = float(spearmanr(*zip(*lv))[0])

    rg = ref_glides(ref)
    eg = {j: {(g.position, g.direction) for g in e.slides} for j, e in enumerate(est) if e.slides}
    s["slides"] = (sum(len(rg.get(i, set()) & eg.get(j, set())) for i, j in matched),
                   sum(map(len, eg.values())), sum(map(len, rg.values())))
    vib = [(ref[i].vibrato, est[j].vibrato) for i, j in matched if ref[i].vibrato and est[j].vibrato]
    s["vib_rate"] = float(np.mean([abs(b.rate_hz - a.rate_hz) for a, b in vib])) if vib else None
    s["vib_depth"] = float(np.mean([abs(b.depth_cents - a.depth_cents) / a.depth_cents for a, b in vib])) if vib else None
    s["vibrato"] = _vibrato_counts(ref, est, matched)

    cerr = []
    for i, j in matched:
        e, r = est[j], ref[i]
        if e.contour is not None and len(e.contour[1]):
            m = (times >= max(e.onset, r.onset)) & (times < min(e.offset, r.offset)) & np.isfinite(rc)
            cerr.extend(np.abs(100 * (_contour_at(e, times[m]) - rc[m])))
    s["contour"] = float(np.median(cerr)) if cerr else None
    return s


def _timing(prefix, errs):
    a = np.asarray(errs)
    if not a.size:
        return {f"{prefix}_{k}_ms": undefined() for k in ("mean", "median", "p90_abs")}
    return {f"{prefix}_mean_ms": ok(a.mean()), f"{prefix}_median_ms": ok(np.median(a)), f"{prefix}_p90_abs_ms": ok(np.percentile(np.abs(a), 90))}


def _pooled(stats):
    tot = lambda k: sum(s[k] for s in stats)
    minutes = tot("duration") / 60
    pairs, n_ref = tot("pitch_pairs"), tot("n_ref")
    n_est_pos = sum(s["n_est"] for s in stats if s["n_ref"])
    p, r, f = _prf(*(sum(s["slides"][k] for s in stats) for k in range(3)))
    vp, vr, vf = _prf(*(sum(s["vibrato"][k] for s in stats) for k in range(3)))
    return {
        "pitch_pairs": ok(pairs), "unmatched_reference_notes": ok(tot("unmatched_reference_notes")),
        "unmatched_estimated_notes": ok(tot("unmatched_estimated_notes")),
        "pitch_pairs_without_float": ok(tot("pitch_pairs_without_float")),
        "octave_error_rate": val(tot("octave_errors") / pairs if pairs else None),
        "false_notes": ok(tot("false_notes")), "false_notes_per_minute": ok(tot("false_notes") / minutes),
        "unmatched_notes_per_minute": ok(tot("unmatched_notes") / minutes),
        "notes_per_reference": val(n_est_pos / n_ref if n_ref else None),
        "slide_precision": val(p), "slide_recall": val(r), "slide_f1": val(f),
        "vibrato_precision": val(vp), "vibrato_recall": val(vr), "vibrato_f1": val(vf),
    }


PER_CLIP = {
    "pitch_error_median_abs_cents": "pitch_error_median_abs_cents", "pitch_error_mean_signed_cents": "pitch_error_mean_signed_cents",
    "pitch_accuracy_25c": "rpa25", "voicing_false_alarm": "vfa", "dynamics_spearman": "spearman",
    "timing_drift_ms_per_minute": "drift", "vibrato_rate_error_hz": "vib_rate", "vibrato_depth_rel_error": "vib_depth",
    "contour_error_median_abs_cents": "contour",
}


def _gate(metrics, supports):
    return {k: unsupported(REQUIRES[k]) if k in REQUIRES and REQUIRES[k] not in supports else v for k, v in metrics.items()}


def clip_metrics(s) -> dict:
    m = _pooled([s])
    m.update({k: val(s[src]) for k, src in PER_CLIP.items()})
    m.update(_timing("onset_error", s["on_err"]))
    m.update(_timing("offset_error", s["off_err"]))
    return _gate(m, s["supports"])


def recall_by_level(stats) -> dict:
    rows = [row for s in stats for row in s["levels"]]

    def bands(spec, col, upper_inclusive=False):
        out = {}
        for name, lo, hi in spec:
            hits = [r[2] for r in rows if (lo < r[col] <= hi if upper_inclusive else lo <= r[col] < hi)]
            out[name] = {**val(sum(hits) / len(hits) if hits else None), "notes": len(hits)}
        return out

    return {"absolute_dbfs": bands(ABS_BANDS, 0), "relative_db": bands(REL_BANDS, 1, True)}


def aggregate(stats) -> dict:
    """Counts and rates are pooled; other metrics are unweighted means of the clips where they are defined."""
    per = [clip_metrics(s) for s in stats]
    supports = set.intersection(*(set(s["supports"]) for s in stats))
    out = {k: {**v, "aggregation": "pooled"} for k, v in _gate(_pooled(stats), supports).items()}
    for k in per[0]:
        if k in out:
            continue
        vals = [p[k]["value"] for p in per if p[k]["status"] == "ok"]
        if per[0][k]["status"] == "not_supported":
            out[k] = per[0][k]
        else:
            out[k] = {**val(np.mean(vals) if vals else None), "aggregation": "clip_mean", "clips": len(vals)}
    return out


def tracking_metrics(ref, track, duration, curves=None) -> dict:
    times, rc = reference_curve(ref, curves, duration)
    ec = np.full(times.size, np.nan)
    if track is not None and len(track.times):
        idx = np.clip(np.floor(times / track.hop_seconds + 0.5).astype(int), 0, len(track.times) - 1)
        ec = np.where(track.voiced[idx], track.midi[idx], np.nan)
    rpa, vfa = frame_scores(times, rc, ec)
    voiced = np.isfinite(rc)
    both = voiced & np.isfinite(ec)
    err = np.abs(100 * (ec[both] - rc[both]))
    return {
        "pitch_accuracy_25c": val(rpa), "voicing_false_alarm": val(vfa),
        "voicing_recall": val(both.sum() / voiced.sum() if voiced.any() else None),
        "contour_error_median_abs_cents": val(np.median(err) if err.size else None),
        "octave_error_rate": val(np.mean((np.abs(err - 1200) <= OCTAVE_TOL) | (np.abs(err - 2400) <= OCTAVE_TOL)) if err.size else None),
    }
