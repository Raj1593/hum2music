export type PianoSampleStatus = "idle" | "loading" | "ready" | "fallback";

export type PianoSampleHit = {
  buffer: AudioBuffer;
  playbackRate: number;
};

const SAMPLE_LOW = 36;
const SAMPLE_HIGH = 84;

export class PianoSampler {
  private buffers = new Map<number, AudioBuffer>();
  private loadPromise: Promise<PianoSampleStatus> | null = null;
  status: PianoSampleStatus = "idle";
  error: string | null = null;

  async load(context: AudioContext): Promise<PianoSampleStatus> {
    if (this.status === "ready" || this.status === "fallback") return this.status;
    if (this.loadPromise) return this.loadPromise;
    this.status = "loading";
    this.loadPromise = this.loadAll(context);
    return this.loadPromise;
  }

  resolve(pitch: number): PianoSampleHit | null {
    if (this.buffers.size === 0) return null;
    const exact = this.buffers.get(pitch);
    if (exact) return { buffer: exact, playbackRate: 1 };

    let nearest = SAMPLE_LOW;
    let best = Number.POSITIVE_INFINITY;
    for (const midi of this.buffers.keys()) {
      const distance = Math.abs(midi - pitch);
      if (distance < best) {
        best = distance;
        nearest = midi;
      }
    }
    const buffer = this.buffers.get(nearest);
    if (!buffer) return null;
    return { buffer, playbackRate: 2 ** ((pitch - nearest) / 12) };
  }

  private async loadAll(context: AudioContext): Promise<PianoSampleStatus> {
    const pitches = Array.from({ length: SAMPLE_HIGH - SAMPLE_LOW + 1 }, (_, index) => SAMPLE_LOW + index);
    let loaded = 0;
    const batchSize = 4;
    for (let index = 0; index < pitches.length; index += batchSize) {
      const batch = pitches.slice(index, index + batchSize);
      const results = await Promise.allSettled(
        batch.map(async (pitch) => {
          const response = await fetch(`/samples/piano/${pitch}.mp3`);
          if (!response.ok) {
            throw new Error(`Missing piano sample ${pitch}`);
          }
          const data = await response.arrayBuffer();
          const buffer = await context.decodeAudioData(data.slice(0));
          this.buffers.set(pitch, buffer);
        }),
      );
      loaded += results.filter((result) => result.status === "fulfilled").length;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (loaded === 0) {
      this.status = "fallback";
      this.error = "Piano samples could not be loaded. Using the fallback synth.";
      return this.status;
    }
    this.status = loaded === pitches.length ? "ready" : "fallback";
    this.error =
      loaded < pitches.length
        ? `Loaded ${loaded} of ${pitches.length} piano samples. Missing notes use the nearest sample.`
        : null;
    return this.status;
  }
}

export const pianoSampler = new PianoSampler();

if (typeof window !== "undefined") {
  (window as Window & { hum2musicPiano?: PianoSampler }).hum2musicPiano = pianoSampler;
}

export function isPianoInstrument(instrumentId: string): boolean {
  return instrumentId.includes("piano");
}

export function velocityGain(velocity: number): number {
  const normalized = Math.max(1, Math.min(127, velocity)) / 127;
  return 0.12 + normalized ** 1.45 * 0.78;
}
