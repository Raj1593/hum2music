"""Command line for the v2 benchmark. Run from backend/: python -m benchmark.v2.evaluate --help"""

import argparse
import json
import platform
import sys
from importlib.metadata import version
from pathlib import Path

import numpy as np

from benchmark.dataset import DatasetError, sha256_file
from benchmark.evaluate import CONDITIONS as V1_CONDITIONS, ROOT, _source_hash
from benchmark.v2 import adapter
from benchmark.v2 import metrics as M
from benchmark.v2.schema import CATEGORIES, SCHEMA_VERSION, Dataset, load_dataset

TRANSCRIBE = {k: V1_CONDITIONS[k] for k in ("max_duration_seconds", "min_duration_seconds", "analysis_sample_rate", "reference_hz")}
CONDITIONS = {
    "transcriber": "app.audio.extract.extract_midi_from_file (unmodified)", **TRANSCRIBE,
    "onset_match_seconds": M.MATCH_ONSET, "pitch_match_cents": M.MATCH_PITCH, "fine_tolerance_cents": M.FINE_TOL,
    "octave_tolerance_cents": M.OCTAVE_TOL, "frame_seconds": 0.01,
}
SCOPE = {
    "synthetic": "Synthetic audio only. These scores describe generated tones and are not evidence of accuracy on human voices.",
    "real": "Labelled real recordings. Scores apply to this set of performers and conditions.",
}
BASELINE = ROOT / "v2-baseline-results.json"


def _legacy_mean(rows):
    rows = [r for r in rows if r]
    return {k: round(float(np.mean([r[k] for r in rows])), 4) for k in rows[0]} if rows else None


def _mean_block(blocks):
    out = {}
    for k in blocks[0]:
        vals = [b[k]["value"] for b in blocks if b[k]["status"] == "ok"]
        out[k] = {**M.val(np.mean(vals) if vals else None), "aggregation": "clip_mean", "clips": len(vals)}
    return out


def _group(rows):
    g = {"recordings": len(rows), "reference_notes": sum(s["n_ref"] for _, s in rows),
         "estimated_notes": sum(s["n_est"] for _, s in rows),
         "legacy": _legacy_mean([i["legacy"] for i, _ in rows]),
         "extended": M.aggregate([s for _, s in rows]),
         "recall_by_level": M.recall_by_level([s for _, s in rows])}
    if "tracking" in rows[0][0]:
        g["tracking"] = _mean_block([i["tracking"] for i, _ in rows])
    return g


def evaluate(dataset: Dataset, tracking: bool = False, transcribe=None) -> dict:
    transcribe = transcribe or (lambda p: adapter.transcribe(p, TRANSCRIBE))
    head = {"kind": dataset.kind, "dataset": dataset.name, "scope": SCOPE[dataset.kind]}
    if not dataset.recordings:
        return {**head, "status": "pending", "recordings": 0, "reason": "No labelled recordings have been supplied."}
    rows = []
    for rec in dataset.recordings:
        est = transcribe(rec.path)
        s = M.raw_stats(rec.notes, est, rec.duration, rec.curves)
        item = {"id": rec.id, "category": rec.category, "subcategory": rec.subcategory, "sha256": rec.sha256,
                "sample_rate": rec.sample_rate, "duration_seconds": round(rec.duration, 4),
                "reference_notes": s["n_ref"], "estimated_notes": s["n_est"],
                "legacy": M.legacy(rec.notes, est.notes, rec.duration), "extended": M.clip_metrics(s)}
        if tracking:
            item["tracking"] = M.tracking_metrics(rec.notes, adapter.track(rec.path, TRANSCRIBE), rec.duration, rec.curves)
        if sha256_file(rec.path) != rec.sha256 or (rec.curves_path and sha256_file(rec.curves_path) != rec.curves_sha256):
            raise DatasetError(f"{rec.id}: input changed during evaluation")
        rows.append((item, s))

    by_cat, by_sub = {}, {}
    for c in CATEGORIES:
        sub = [r for r in rows if r[0]["category"] == c]
        if sub:
            by_cat[c] = _group(sub)
            for name in dict.fromkeys(r[0]["subcategory"] for r in sub):
                by_sub[f"{c}/{name}"] = _group([r for r in sub if r[0]["subcategory"] == name])
    return {**head, "status": "evaluated", "supports": rows[0][1]["supports"],
            "duration_seconds": round(sum(r.duration for r in dataset.recordings), 2),
            **_group(rows), "by_category": by_cat, "by_subcategory": by_sub, "items": [i for i, _ in rows]}


def write_new(path: Path, report: dict) -> None:
    """Create a results file. Never replaces an existing one."""
    try:
        with open(path, "x", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(report, indent=1, allow_nan=False) + "\n")
    except FileExistsError:
        raise DatasetError(f"{path} already exists; refusing to overwrite") from None


def run(out: Path, real: Path | None = None, tracking=False, only=None, save_baseline: Path | None = None) -> dict:
    from benchmark.v2.cases import all_cases
    from benchmark.v2.synth import generate

    out = Path(out)
    if out.exists() and any(out.iterdir()):
        raise DatasetError(f"{out} is not empty; choose a new output directory")
    if save_baseline and (Path(save_baseline).exists() or only):
        raise DatasetError("a baseline needs the full suite and a path that does not exist")
    real_set = load_dataset(real, "real") if real else Dataset("real", "hum2music-real-v2", ())
    cases = [c for c in all_cases() if not only or c.category in only or c.id in only]
    if not cases:
        raise DatasetError("no cases match --only")
    out.mkdir(parents=True, exist_ok=True)
    synthetic = load_dataset(generate(out / "synthetic", cases), "synthetic")
    report = {
        "schema_version": SCHEMA_VERSION,
        "conditions": {**CONDITIONS, "tracking": tracking, "subset": sorted(only) if only else None,
                       "transcriber_source_sha256": _source_hash()},
        "environment": {"python": platform.python_version(), **{p: version(p) for p in ("librosa", "numpy", "scipy", "numba", "soundfile", "mir_eval")}},
        "synthetic": evaluate(synthetic, tracking),
        "real": evaluate(real_set, tracking),
    }
    write_new(out / "results.json", report)
    if save_baseline:
        write_new(Path(save_baseline), report)
    return report


def compare(before: dict, after: dict) -> list[tuple[str, float, float]]:
    """Differences in note F1 between two sections of the same kind and dataset."""
    if before.get("kind") != after.get("kind"):
        raise DatasetError(f"cannot compare {before.get('kind')} results with {after.get('kind')} results")
    if before.get("dataset") != after.get("dataset") or "by_category" not in before or "by_category" not in after:
        raise DatasetError("results must come from the same evaluated dataset")
    if {i["id"] for i in before["items"]} != {i["id"] for i in after["items"]}:
        raise DatasetError("results cover different recordings")
    pairs = [("overall", before, after)] + [(c, before["by_category"][c], after["by_category"][c]) for c in before["by_category"]]
    return [(name, a["legacy"]["note_f1"], b["legacy"]["note_f1"]) for name, a, b in pairs if a["legacy"]]


def _show(m):
    return f"{m['value']:.3f}" if m["status"] == "ok" else m["status"]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("run")
    r.add_argument("--out", type=Path, default=ROOT / "output" / "v2")
    r.add_argument("--real", type=Path, help="schema v2 manifest of real recordings")
    r.add_argument("--tracking", action="store_true", help="also score the internal pitch track")
    r.add_argument("--only", nargs="+", help="limit to these categories or case ids")
    r.add_argument("--save-baseline", action="store_true", help=f"also write {BASELINE.name} if absent")
    v = sub.add_parser("validate")
    v.add_argument("manifest", type=Path)
    c = sub.add_parser("compare")
    c.add_argument("before", type=Path)
    c.add_argument("after", type=Path)
    c.add_argument("--kind", choices=("synthetic", "real"), default="synthetic")
    args = parser.parse_args(argv)
    try:
        if args.command == "validate":
            print(f"{len(load_dataset(args.manifest, 'real').recordings)} valid recordings")
        elif args.command == "compare":
            a, b = (json.loads(p.read_text(encoding="utf-8")) for p in (args.before, args.after))
            print(f"[{args.kind}] {SCOPE[args.kind]}")
            for name, x, y in compare(a[args.kind], b[args.kind]):
                print(f"  {name:12s} note_f1 {x:.4f} -> {y:.4f} ({y - x:+.4f})")
        else:
            report = run(args.out, args.real, args.tracking, args.only, BASELINE if args.save_baseline else None)
            for kind in ("synthetic", "real"):
                sec = report[kind]
                print(f"[{kind}] {sec['status']}: {sec['recordings']} recordings. {sec['scope']}")
                for name, g in sec.get("by_category", {}).items():
                    f1 = f"{g['legacy']['note_f1']:.3f}" if g["legacy"] else "n/a"
                    print(f"  {name:12s} note_f1 {f1}  false/min {_show(g['extended']['false_notes_per_minute'])}")
            print(f"wrote {args.out / 'results.json'}")
    except (DatasetError, OSError, KeyError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
