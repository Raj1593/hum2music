import { SampleBank } from "@/lib/instruments/sample-bank";
import { isSampledPiano } from "@/lib/instruments/catalog";
import type { SampleHit, SampleLoadStatus } from "@/lib/instruments/types";

export type PianoSampleStatus = SampleLoadStatus;
export type PianoSampleHit = SampleHit;

export class PianoSampler {
  private bank = new SampleBank({
    basePath: "/samples/piano",
    low: 36,
    high: 84,
    targetPeak: 0.72,
  });

  get status(): PianoSampleStatus {
    return this.bank.status;
  }

  get error(): string | null {
    return this.bank.error;
  }

  get loaded(): number {
    return this.bank.loaded;
  }

  get total(): number {
    return this.bank.total;
  }

  async load(context: AudioContext): Promise<PianoSampleStatus> {
    return this.bank.load(context);
  }

  resolve(pitch: number): PianoSampleHit | null {
    return this.bank.resolve(pitch);
  }
}

export const pianoSampler = new PianoSampler();

if (typeof window !== "undefined") {
  (window as Window & { hum2musicPiano?: PianoSampler }).hum2musicPiano = pianoSampler;
}

export function isPianoInstrument(instrumentId: string): boolean {
  return isSampledPiano(instrumentId) || instrumentId === "grand-piano";
}

export function velocityGain(velocity: number): number {
  const normalized = Math.max(1, Math.min(127, velocity)) / 127;
  return 0.18 + normalized ** 1.35 * 0.72;
}
