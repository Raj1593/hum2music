import json

import pytest

from benchmark.dataset import DatasetError, Note, coverage_warnings, load_dataset, sha256_file
from benchmark.evaluate import ROOT, evaluate, run
from benchmark.metrics import score
from benchmark.synthetic import generate


@pytest.fixture(scope="module")
def synthetic_manifest(tmp_path_factory):
    return generate(tmp_path_factory.mktemp("synthetic"))


def _real(tmp_path, synthetic_manifest, **consent):
    entry = json.loads(synthetic_manifest.read_text())["recordings"][0]
    (tmp_path / "a.wav").write_bytes((synthetic_manifest.parent / entry["file"]).read_bytes())
    entry["file"] = "a.wav"
    entry["metadata"] = {"performer_id": "p", "device": "d", "environment": "e", "annotator": "a"}
    entry["consent"] = {"granted": True, "date": "2026-12-30", "owner": "p", "license": "test", "record_ref": "c1", **consent}
    return entry


def _write(tmp_path, entries, kind="real"):
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps({"schema_version": 1, "kind": kind, "recordings": entries}))
    return path


def test_synthetic_set_covers_all_categories(synthetic_manifest, tmp_path):
    dataset = load_dataset(synthetic_manifest, "synthetic")
    assert coverage_warnings(dataset) == []
    again = load_dataset(generate(tmp_path, limit=1), "synthetic")
    assert again.recordings[0].sha256 == dataset.recordings[0].sha256


def test_metrics_on_known_cases():
    ref = [Note(60, 0.5, 1.0), Note(64, 1.5, 2.0)]
    perfect = score(ref, ref, 2.5)
    assert all(v == pytest.approx(1.0) for v in perfect.values())
    octave = score(ref, [Note(n.pitch + 12, n.onset, n.offset) for n in ref], 2.5)
    assert octave["note_f1"] == 0 and octave["raw_pitch_accuracy"] == 0
    assert octave["raw_chroma_accuracy"] == pytest.approx(1.0) and octave["onset_f1"] == pytest.approx(1.0)
    late = score(ref, [Note(n.pitch, n.onset + 0.08, n.offset) for n in ref], 2.5)
    assert late["onset_f1"] == 0 and late["onset_f1_100ms"] == pytest.approx(1.0)
    assert score(ref, [], 2.5)["note_recall"] == 0


def test_empty_real_set_is_pending(tmp_path):
    assert evaluate(load_dataset(_write(tmp_path, []), "real"))["status"] == "pending"


def test_committed_real_manifest_is_valid():
    load_dataset(ROOT / "real" / "manifest.json", "real")


@pytest.mark.parametrize("consent", [{"granted": False}, {"withdrawn": True}, {"owner": ""}, {"date": "soon"}])
def test_real_recordings_need_consent(tmp_path, synthetic_manifest, consent):
    with pytest.raises(DatasetError, match="consent"):
        load_dataset(_write(tmp_path, [_real(tmp_path, synthetic_manifest, **consent)]), "real")


def test_invalid_entries_are_rejected(tmp_path, synthetic_manifest):
    with pytest.raises(DatasetError, match="expected a real"):
        load_dataset(synthetic_manifest, "real")
    for change in ({"sha256": "0"}, {"sample_rate": 8000}, {"categories": ["x"]}, {"file": "../a.wav"},
                   {"notes": [{"pitch": 60, "octave": 5, "onset": 0, "offset": 1}]},
                   {"notes": [{"pitch": 60, "onset": 1, "offset": 0.5}]}):
        entry = {**_real(tmp_path, synthetic_manifest), **change}
        with pytest.raises(DatasetError):
            load_dataset(_write(tmp_path, [entry]), "real")


def test_run_keeps_sections_separate_and_audio_unchanged(tmp_path, synthetic_manifest):
    entry = _real(tmp_path, synthetic_manifest)
    report = run(_write(tmp_path, [entry]), tmp_path / "out", limit=1)
    assert report["synthetic"]["kind"] == "synthetic" and report["real"]["kind"] == "real"
    assert report["real"]["recordings"] == 1
    assert sha256_file(tmp_path / "a.wav") == entry["sha256"]
