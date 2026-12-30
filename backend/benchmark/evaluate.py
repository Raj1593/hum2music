"""Command line for the transcription benchmark. Run from backend/: python -m benchmark.evaluate --help"""

import argparse
import hashlib
import json
import platform
import sys
from importlib.metadata import version
from pathlib import Path

import numpy as np

from benchmark.dataset import CATEGORIES, Dataset, DatasetError, coverage_warnings, load_dataset, probe, sha256_file

ROOT = Path(__file__).resolve().parents[2] / "benchmark"
CONDITIONS = {
    "transcriber": "app.audio.extract.extract_midi_from_file (unmodified)",
    "analysis_sample_rate": 22050,
    "reference_hz": 440.0,
    "min_duration_seconds": 0.12,
    "max_duration_seconds": 60.0,
    "estimated_pitch": "integer MIDI note returned by the transcriber, before tuning or quantization",
    "onset_tolerance_seconds": 0.05,
    "pitch_tolerance_cents": 50.0,
    "frame_seconds": 0.01,
    "aggregation": "unweighted mean over recordings",
}


def _mean(rows):
    return {key: round(float(np.mean([row[key] for row in rows])), 4) for key in rows[0]}


def evaluate(dataset: Dataset) -> dict:
    from app.audio.extract import ALGORITHM, extract_midi_from_file
    from benchmark.metrics import estimated_notes, score

    if not dataset.recordings:
        return {"kind": dataset.kind, "dataset": dataset.name, "status": "pending", "recordings": 0,
                "reason": "No labelled recordings have been supplied."}

    items = []
    for rec in dataset.recordings:
        result = extract_midi_from_file(
            rec.path,
            max_duration_seconds=CONDITIONS["max_duration_seconds"],
            min_duration_seconds=CONDITIONS["min_duration_seconds"],
            analysis_sample_rate=CONDITIONS["analysis_sample_rate"],
            reference_hz=CONDITIONS["reference_hz"],
        )
        if sha256_file(rec.path) != rec.sha256:
            raise DatasetError(f"{rec.id}: recording changed during evaluation")
        estimate = estimated_notes(result)
        items.append({
            "id": rec.id, "categories": list(rec.categories), "sample_rate": rec.sample_rate,
            "duration_seconds": rec.duration, "reference_notes": len(rec.notes), "estimated_notes": len(estimate),
            "metrics": {k: round(v, 4) for k, v in score(rec.notes, estimate, rec.duration).items()},
        })

    by_category = {}
    for category in CATEGORIES:
        rows = [i["metrics"] for i in items if category in i["categories"]]
        if rows:
            by_category[category] = {"recordings": len(rows), **_mean(rows)}
    durations = [i["duration_seconds"] for i in items]
    return {
        "kind": dataset.kind, "dataset": dataset.name, "status": "evaluated", "algorithm": ALGORITHM,
        "recordings": len(items),
        "reference_notes": sum(i["reference_notes"] for i in items),
        "estimated_notes": sum(i["estimated_notes"] for i in items),
        "duration_seconds": {"total": round(sum(durations), 2), "min": min(durations), "max": max(durations)},
        "sample_rates": sorted({i["sample_rate"] for i in items}),
        "warnings": coverage_warnings(dataset),
        "overall": _mean([i["metrics"] for i in items]),
        "by_category": by_category,
        "items": items,
    }


def _source_hash() -> str:
    digest = hashlib.sha256()
    for path in sorted((Path(__file__).resolve().parents[1] / "app" / "audio").glob("*.py")):
        digest.update(path.name.encode() + path.read_bytes().replace(b"\r\n", b"\n"))
    return digest.hexdigest()


def run(real_manifest: Path, out: Path, limit: int | None = None) -> dict:
    from benchmark.synthetic import generate

    real = load_dataset(real_manifest, "real")
    synthetic = load_dataset(generate(out / "synthetic", limit), "synthetic")
    report = {
        "conditions": {**CONDITIONS, "transcriber_source_sha256": _source_hash()},
        "environment": {"python": platform.python_version(), **{p: version(p) for p in ("librosa", "numpy", "scipy", "numba", "soundfile", "mir_eval")}},
        # The two sections are deliberately never combined.
        "synthetic": evaluate(synthetic),
        "real": evaluate(real),
    }
    (out / "results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    runner = sub.add_parser("run", help="evaluate synthetic and real datasets separately")
    runner.add_argument("--real", type=Path, default=ROOT / "real" / "manifest.json")
    runner.add_argument("--out", type=Path, default=ROOT / "output")
    runner.add_argument("--limit", type=int, help="evaluate only the first N synthetic clips (smoke test)")
    check = sub.add_parser("validate", help="validate a real-recording manifest")
    check.add_argument("--real", type=Path, default=ROOT / "real" / "manifest.json")
    inspect = sub.add_parser("inspect", help="print the hash, sample rate and duration of WAV files")
    inspect.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args(argv)

    try:
        if args.command == "inspect":
            for path in args.files:
                print(json.dumps({"file": path.name, **probe(path)}))
        elif args.command == "validate":
            dataset = load_dataset(args.real, "real")
            print(f"{len(dataset.recordings)} valid recordings")
            for warning in coverage_warnings(dataset):
                print(f"warning: {warning}")
        else:
            report = run(args.real, args.out, args.limit)
            for kind in ("synthetic", "real"):
                section = report[kind]
                print(f"[{kind}] {section['status']}: {section['recordings']} recordings")
                for key, value in section.get("overall", {}).items():
                    print(f"  {key}: {value:.3f}")
            print(f"wrote {args.out / 'results.json'}")
    except DatasetError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
