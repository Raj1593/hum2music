"""Build the HUM2MUSIC grand piano sample set from the Salamander Grand Piano V3.

Usage, from the repository root with the backend virtualenv active:
    python scripts/build_piano_samples.py [--cache DIR]

Source: Salamander Grand Piano V3 by Alexander Holm, licensed CC BY 3.0.
"""

import argparse
import json
import re
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

import httpx
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

COMMIT = "3382bf9496bba2486f5ab0de55a264d1dfc38404"
REPO = "https://github.com/sfzinstruments/SalamanderGrandPiano"
RAW = f"https://raw.githubusercontent.com/sfzinstruments/SalamanderGrandPiano/{COMMIT}"
OUT = Path(__file__).resolve().parent.parent / "frontend" / "public" / "samples" / "salamander-v1"

# (id, source layer, lowest velocity, highest velocity)
LAYERS = [("soft", 4, 1, 52), ("medium", 8, 53, 78), ("firm", 12, 79, 104), ("loud", 15, 105, 127)]
TARGET_LOUDNESS_DB = -20.0
MAX_PEAK = 0.89


def fetch(client, cache, rel):
    path = cache / rel
    if path.exists() and path.stat().st_size:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(5):
        try:
            response = client.get(f"{RAW}/{quote(rel)}")
            response.raise_for_status()
            path.write_bytes(response.content)
            return path
        except httpx.HTTPError:
            if attempt == 4:
                raise
            time.sleep(2 * (attempt + 1))


def defines(text):
    return dict(re.findall(r"#define\s+\$(\w+)\s+(\S+)", text))


def max_seconds(root):
    # Bass strings ring far longer than treble strings.
    return float(np.interp(root, [21, 36, 60, 84, 108], [10, 9, 7, 4, 2.5]))


def loudness_db(audio, rate):
    """Approximate K-weighted loudness of the first 400 ms."""
    head = audio[: int(0.4 * rate)]
    weighted = sosfilt(butter(2, 60, "highpass", fs=rate, output="sos"), head, axis=0)
    weighted = weighted + 0.58 * sosfilt(butter(1, 1500, "highpass", fs=rate, output="sos"), weighted, axis=0)
    return 10 * np.log10(np.mean(weighted**2) + 1e-12)


def prepare(audio, rate, root, offset):
    audio = sosfilt(butter(2, 22, "highpass", fs=rate, output="sos"), audio, axis=0)
    start = max(0, offset - int(0.002 * rate))
    audio = audio[start:].copy()
    peak = np.abs(audio).max()

    # Cut where the note has decayed 55 dB, or at the register limit.
    block = int(0.05 * rate)
    count = len(audio) // block
    env = np.abs(audio[: count * block]).reshape(count, -1).max(axis=1)
    audible = np.nonzero(env > peak * 10 ** (-55 / 20))[0]
    end = min(len(audio), (audible[-1] + 1) * block, int(max_seconds(root) * rate))
    audio = audio[:end]

    fade_in = int(0.002 * rate)
    audio[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
    fade_out = int(min(1.5, end / rate * 0.25) * rate)
    audio[-fade_out:] *= (np.cos(np.linspace(0, np.pi / 2, fade_out)) ** 2)[:, None]
    return audio


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", default=str(Path(tempfile.gettempdir()) / "salamander-src"))
    cache = Path(parser.parse_args().cache)
    client = httpx.Client(timeout=120, follow_redirects=True)

    def text(rel):
        return fetch(client, cache, rel).read_text(encoding="utf-8")

    tuning = defines(text("Data/tune_ret.txt"))
    regions = []
    for line in text("Data/region.txt").splitlines():
        m = re.search(r"region_label=(\d+).*lokey=(\d+) hikey=(\d+) pitch_keycenter=(\d+) sample=(\S+)\$VEL", line)
        if m:
            label, low, high, root, name = m.groups()
            regions.append(dict(label=label, low=int(low), high=int(high), root=int(root), name=name))
    assert len(regions) == 30

    jobs = []
    for layer_id, source, _, _ in LAYERS:
        offsets = defines(text(f"Data/vel_{source:02d}.txt"))
        for region in regions:
            jobs.append((layer_id, region, f"Samples/{region['name']}v{source}.flac", int(offsets[f"OFF{region['label']}"])))
    with ThreadPoolExecutor(8) as pool:
        paths = list(pool.map(lambda job: fetch(client, cache, job[2]), jobs))

    OUT.mkdir(parents=True, exist_ok=True)
    samples = {layer_id: [] for layer_id, *_ in LAYERS}
    for (layer_id, region, _, offset), path in zip(jobs, paths):
        audio, rate = sf.read(path, always_2d=True)
        audio = prepare(audio, rate, region["root"], offset)
        # Level-match every sample; the engine applies one continuous velocity curve.
        gain_db = TARGET_LOUDNESS_DB - loudness_db(audio, rate)
        gain = 10 ** (gain_db / 20)
        stored = min(gain, MAX_PEAK / np.abs(audio).max())
        name = f"{layer_id}/{region['root']}.mp3"
        (OUT / layer_id).mkdir(exist_ok=True)
        sf.write(OUT / name, (audio * stored).astype(np.float32), rate, format="MP3", subtype="MPEG_LAYER_III",
                 bitrate_mode="VARIABLE", compression_level=0.15)
        samples[layer_id].append({
            "file": name,
            "root": region["root"],
            "low": region["low"],
            "high": region["high"],
            "tuneCents": int(tuning[f"TUNE{region['label']}"]),
            "gainDb": round(float(20 * np.log10(gain / stored)), 2),
            "seconds": round(len(audio) / rate, 3),
        })

    manifest = {
        "id": "salamander-v1",
        "name": "Salamander Grand Piano",
        "range": [21, 108],
        "undampedFrom": 89,
        "credit": {
            "author": "Alexander Holm",
            "license": "CC BY 3.0",
            "licenseUrl": "https://creativecommons.org/licenses/by/3.0/",
            "source": f"{REPO}/tree/{COMMIT}",
        },
        "layers": [
            {"id": layer_id, "minVelocity": low, "maxVelocity": high, "samples": samples[layer_id]}
            for layer_id, _, low, high in LAYERS
        ],
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8", newline="\n")
    (OUT / "CC-BY-3.0.txt").write_bytes(fetch(client, cache, "LICENSE").read_bytes())


if __name__ == "__main__":
    main()
