"""Command line for the P1.5 benchmark. Run from backend/: python -m benchmark.p15.evaluate --help"""

import argparse
import json
import platform
import sys
from importlib.metadata import version
from pathlib import Path

from benchmark.dataset import DatasetError
from benchmark.evaluate import ROOT, _source_hash
from benchmark.v2.evaluate import CONDITIONS, evaluate, write_new
from benchmark.v2.schema import SCHEMA_VERSION, load_dataset

BASELINE = ROOT / "p15-baseline-results.json"


def run(out: Path, save_baseline: Path | None = None) -> dict:
    from benchmark.p15.cases import all_cases
    from benchmark.p15.synth import generate

    out = Path(out)
    if out.exists() and any(out.iterdir()):
        raise DatasetError(f"{out} is not empty; choose a new output directory")
    if save_baseline and Path(save_baseline).exists():
        raise DatasetError("a baseline needs a path that does not exist")
    out.mkdir(parents=True, exist_ok=True)
    synthetic = load_dataset(generate(out / "synthetic", all_cases()), "synthetic")
    report = {
        "schema_version": SCHEMA_VERSION,
        "conditions": {**CONDITIONS, "tracking": False, "subset": None, "transcriber_source_sha256": _source_hash()},
        "environment": {"python": platform.python_version(), **{p: version(p) for p in ("librosa", "numpy", "scipy", "numba", "soundfile", "mir_eval")}},
        "synthetic": evaluate(synthetic, False),
        "real": {"kind": "real", "dataset": "hum2music-real-p15", "status": "pending", "recordings": 0,
                 "reason": "No labelled recordings have been supplied.",
                 "scope": "Labelled real recordings. Scores apply to this set of performers and conditions."},
    }
    write_new(out / "results.json", report)
    if save_baseline:
        write_new(Path(save_baseline), report)
    return report


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("run")
    r.add_argument("--out", type=Path, default=ROOT / "output" / "p15")
    r.add_argument("--save-baseline", action="store_true", help=f"also write {BASELINE.name} if absent")
    args = parser.parse_args(argv)
    try:
        report = run(args.out, BASELINE if args.save_baseline else None)
        sec = report["synthetic"]
        print(f"[synthetic] {sec['status']}: {sec['recordings']} recordings. {sec['scope']}")
        for name, g in sec.get("by_category", {}).items():
            f1 = f"{g['legacy']['note_f1']:.3f}" if g["legacy"] else "n/a"
            print(f"  {name:12s} note_f1 {f1}  notes {g['estimated_notes']}/{g['reference_notes']}")
        print(f"wrote {args.out / 'results.json'}")
    except (DatasetError, OSError, KeyError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
