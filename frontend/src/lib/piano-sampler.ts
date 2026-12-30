import { isSampledPiano, PIANO_CAPABILITIES } from "@/lib/instruments/catalog";
import { SampleBank } from "@/lib/instruments/sample-bank";
import { SamplerInstrument, velocityToGain, type SamplerProfile } from "@/lib/instruments/sampler";
import type { SampleLoadProgress, SampleLoadStatus, SampleRequest } from "@/lib/instruments/types";

export type PianoSampleStatus = SampleLoadStatus;

export const PIANO_PROFILE: SamplerProfile = {
  capabilities: PIANO_CAPABILITIES,
  maxVoices: 64,
  outputGain: 1.3,
  dynamicRangeDb: 30,
  attackSeconds: 0.002,
  highpassHz: 25,
  releaseSeconds(pitch) {
    // The top strings have no dampers and ring on after the key is released.
    if (pitch >= 89) return 2.5;
    // Heavier bass strings take longer to damp.
    return 1.1 - (Math.max(21, pitch) - 21) * (0.6 / 67);
  },
};

/** Loaded when no notes are known yet, so a preview or first note is ready. */
export const PIANO_WARMUP: SampleRequest[] = [48, 60, 72].map((pitch) => ({ pitch, velocity: 96 }));

export class PianoSampler {
  readonly bank = new SampleBank({ basePath: "/samples/salamander-v1" });

  get progress(): SampleLoadProgress {
    return this.bank.progress();
  }

  subscribe(listener: () => void): () => void {
    return this.bank.subscribe(listener);
  }

  load(requests: SampleRequest[] = PIANO_WARMUP): Promise<PianoSampleStatus> {
    return this.bank.load(requests.length ? requests : PIANO_WARMUP);
  }

  retry(requests: SampleRequest[] = PIANO_WARMUP): Promise<PianoSampleStatus> {
    return this.bank.retry(requests.length ? requests : PIANO_WARMUP);
  }

  createInstrument(context: BaseAudioContext, output: AudioNode): SamplerInstrument {
    return new SamplerInstrument(context, output, this.bank, PIANO_PROFILE);
  }
}

export const pianoSampler = new PianoSampler();

if (typeof window !== "undefined") {
  (window as Window & { hum2musicPiano?: PianoSampler }).hum2musicPiano = pianoSampler;
}

export function isPianoInstrument(instrumentId: string): boolean {
  return isSampledPiano(instrumentId);
}

export function velocityGain(velocity: number): number {
  return velocityToGain(velocity, PIANO_PROFILE.dynamicRangeDb);
}

export function describePianoProgress(progress: SampleLoadProgress): string {
  switch (progress.status) {
    case "loading":
      return progress.total ? `Loading piano samples ${progress.loaded}/${progress.total}…` : "Loading piano samples…";
    case "ready":
      return `Piano ready (${progress.loaded} sample${progress.loaded === 1 ? "" : "s"} loaded).`;
    case "partial":
      return `${progress.failed} of ${progress.total} piano samples failed to load. Nearby samples are used instead.`;
    case "fallback":
      return (progress.error ?? "Piano samples could not be loaded. Using the fallback synth.").replace("Instrument samples", "Piano samples");
    default:
      return "Piano samples not loaded yet.";
  }
}
