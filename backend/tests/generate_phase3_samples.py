"""Generate Phase 3 evaluation WAV files. Not imported by pytest."""

from pathlib import Path

import numpy as np
import soundfile as sf

OUT = Path(__file__).resolve().parent / "phase3_samples"
SR = 22050


def tone(frequency: float, duration: float, amplitude: float = 0.4) -> np.ndarray:
    times = np.linspace(0, duration, int(SR * duration), endpoint=False)
    envelope = np.minimum(1.0, np.minimum(times / 0.02, (duration - times) / 0.02))
    return (amplitude * envelope * np.sin(2 * np.pi * frequency * times)).astype(np.float32)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    sf.write(OUT / "single_a4.wav", tone(440.0, 1.0), SR, subtype="PCM_16")
    melody = np.concatenate(
        [
            tone(261.63, 0.45),
            np.zeros(int(SR * 0.08), dtype=np.float32),
            tone(329.63, 0.45),
            np.zeros(int(SR * 0.08), dtype=np.float32),
            tone(392.00, 0.55),
        ]
    )
    sf.write(OUT / "melody_c_e_g.wav", melody, SR, subtype="PCM_16")
    sf.write(OUT / "silence.wav", np.zeros(int(SR * 1.0), dtype=np.float32), SR, subtype="PCM_16")
    (OUT / "invalid.wav").write_bytes(b"this is not audio")
    rng = np.random.default_rng(7)
    noisy = tone(293.66, 1.0, amplitude=0.45) + (0.04 * rng.standard_normal(SR)).astype(np.float32)
    sf.write(OUT / "noisy_d4.wav", noisy, SR, subtype="PCM_16")
    print(f"wrote samples to {OUT}")


if __name__ == "__main__":
    main()
