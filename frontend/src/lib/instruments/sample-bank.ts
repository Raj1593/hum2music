import type { SampleHit, SampleLoadProgress, SampleLoadStatus } from "@/lib/instruments/types";

export type SampleBankOptions = {
  basePath: string;
  low: number;
  high: number;
  extension?: string;
  targetPeak?: number;
};

function peakOf(buffer: AudioBuffer): number {
  let peak = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i += 1) {
      peak = Math.max(peak, Math.abs(data[i] ?? 0));
    }
  }
  return peak;
}

export class SampleBank {
  private buffers = new Map<number, AudioBuffer>();
  private makeup = new Map<number, number>();
  private loadPromise: Promise<SampleLoadStatus> | null = null;
  status: SampleLoadStatus = "idle";
  error: string | null = null;
  loaded = 0;
  readonly total: number;

  constructor(private readonly options: SampleBankOptions) {
    this.total = options.high - options.low + 1;
  }

  progress(): SampleLoadProgress {
    return { loaded: this.loaded, total: this.total, status: this.status, error: this.error };
  }

  async load(context: AudioContext): Promise<SampleLoadStatus> {
    if (this.status === "ready" || this.status === "fallback") return this.status;
    if (this.loadPromise) return this.loadPromise;
    this.status = "loading";
    this.loadPromise = this.loadAll(context);
    return this.loadPromise;
  }

  resolve(pitch: number): SampleHit | null {
    if (this.buffers.size === 0) return null;
    const exact = this.buffers.get(pitch);
    if (exact) {
      return { buffer: exact, playbackRate: 1, makeupGain: this.makeup.get(pitch) ?? 1 };
    }

    let nearest = this.options.low;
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
    return {
      buffer,
      playbackRate: 2 ** ((pitch - nearest) / 12),
      makeupGain: this.makeup.get(nearest) ?? 1,
    };
  }

  private async loadAll(context: AudioContext): Promise<SampleLoadStatus> {
    const pitches = Array.from({ length: this.total }, (_, index) => this.options.low + index);
    const extension = this.options.extension ?? "mp3";
    const targetPeak = this.options.targetPeak ?? 0.72;
    const batchSize = 4;

    for (let index = 0; index < pitches.length; index += batchSize) {
      const batch = pitches.slice(index, index + batchSize);
      const results = await Promise.allSettled(
        batch.map(async (pitch) => {
          const response = await fetch(`${this.options.basePath}/${pitch}.${extension}`);
          if (!response.ok) {
            throw new Error(`Missing sample ${pitch}`);
          }
          const data = await response.arrayBuffer();
          const buffer = await context.decodeAudioData(data.slice(0));
          const peak = peakOf(buffer);
          const makeupGain = peak > 0.0001 ? Math.min(12, targetPeak / peak) : 1;
          this.buffers.set(pitch, buffer);
          this.makeup.set(pitch, makeupGain);
          this.loaded += 1;
        }),
      );
      void results;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (this.loaded === 0) {
      this.status = "fallback";
      this.error = "Instrument samples could not be loaded. Using the fallback synth.";
      return this.status;
    }

    this.status = this.loaded === pitches.length ? "ready" : "fallback";
    this.error =
      this.loaded < pitches.length
        ? `Loaded ${this.loaded} of ${pitches.length} samples. Missing notes use the nearest sample.`
        : null;
    return this.status;
  }
}
