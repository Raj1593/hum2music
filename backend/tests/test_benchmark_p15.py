"""The P1.5 suite is separate, deterministic, and readable by the v2 scorer."""

import json

from benchmark.p15 import cases as C, synth
from benchmark.v2.schema import load_dataset


def test_suite_ids_are_unique_and_outside_v2():
    ids = [c.id for c in C.all_cases()]
    assert len(ids) == len(set(ids)) == 15
    assert all(i.startswith("p15_") for i in ids)


def test_generated_manifest_loads(tmp_path):
    manifest = synth.generate(tmp_path)
    data = load_dataset(manifest, "synthetic")
    assert data.name == C.SUITE_NAME and len(data.recordings) == 15
    bend = next(r for r in data.recordings if r.id == "p15_bend_rise_return")
    assert bend.curves is not None
    raw = json.loads(manifest.read_text(encoding="utf-8"))
    assert all("bend" not in n for rec in raw["recordings"] for n in rec["notes"])
