export type InstrumentCategory = "indian" | "western";

export type SynthesisKind = "sampled" | "oscillator" | "noise" | "physical-model" | "neural";

export type Articulation = "normal" | "legato" | "staccato" | "accent";

export const ARTICULATIONS: readonly Articulation[] = ["normal", "legato", "staccato", "accent"];

export type PerformanceControls = {
  /** Vibrato depth in cents. Ignored by instruments that do not support vibrato. */
  vibratoDepth?: number;
  /** Vibrato rate in Hz. */
  vibratoRate?: number;
  /** Ignored by instruments that do not support pitch bend. */
  pitchBendSemitones?: number;
  articulation?: Articulation;
  /** Overall dynamic level, 0 to 1. */
  expression?: number;
  /** Hold the sustain pedal down for the whole performance. */
  sustain?: boolean;
};

/** A span of arrangement steps during which the sustain pedal is held. */
export type PedalSpan = { startStep: number; endStep: number };

export type TrackPerformance = PerformanceControls & { pedal?: PedalSpan[] };

/** Expressive features an instrument really implements. */
export type InstrumentCapabilities = {
  velocityLayers: number;
  articulations: readonly Articulation[];
  sustainPedal: boolean;
  expression: boolean;
  vibrato: boolean;
  pitchBend: boolean;
};

export type InstrumentDefinition = {
  id: string;
  name: string;
  family: string;
  category: InstrumentCategory;
  synthesis: SynthesisKind;
  implemented: boolean;
  sampleBasePath?: string;
  sampleLow?: number;
  sampleHigh?: number;
  capabilities?: InstrumentCapabilities;
  description: string;
};

export type SampleZone = {
  file: string;
  root: number;
  low: number;
  high: number;
  tuneCents: number;
  gainDb: number;
  seconds: number;
};

export type VelocityLayer = {
  id: string;
  minVelocity: number;
  maxVelocity: number;
  samples: SampleZone[];
};

export type SampleManifest = {
  id: string;
  name: string;
  range: [number, number];
  /** First MIDI note without dampers; these notes ring on after note-off. */
  undampedFrom?: number;
  credit: { author: string; license: string; licenseUrl: string; source: string };
  layers: VelocityLayer[];
};

export type SampleRequest = { pitch: number; velocity: number };

export type SampleHit = {
  buffer: AudioBuffer;
  playbackRate: number;
  makeupGain: number;
  layer: string;
  root: number;
};

export type SampleLoadStatus = "idle" | "loading" | "ready" | "partial" | "fallback";

export type SampleLoadProgress = {
  loaded: number;
  total: number;
  failed: number;
  status: SampleLoadStatus;
  error: string | null;
};

/** One note as an instrument should play it. Times are seconds on the audio clock. */
export type PerformedNote = {
  pitch: number;
  velocity: number;
  start: number;
  /** When the key is released. */
  keyUp: number;
  /** When the string is damped; later than keyUp if the pedal holds it. */
  release: number;
  /** Seconds already elapsed when playback resumes inside a note. */
  offset: number;
  articulation: Articulation;
};

/** Contract between the studio transport and any instrument renderer. */
export interface InstrumentRenderer {
  readonly capabilities: InstrumentCapabilities;
  schedule(notes: PerformedNote[]): void;
  setControls(controls: PerformanceControls): void;
  /** Silence everything. Voices end after a short fade. */
  stop(fadeSeconds?: number): void;
  activeVoices(): number;
  dispose(): void;
}
