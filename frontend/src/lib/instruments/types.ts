export type InstrumentCategory = "indian" | "western";

export type SynthesisKind = "sampled" | "oscillator" | "noise" | "physical-model" | "neural";

export type Articulation = "normal" | "legato" | "staccato";

export type PerformanceControls = {
  vibratoDepth?: number;
  vibratoRate?: number;
  pitchBendSemitones?: number;
  articulation?: Articulation;
  expression?: number;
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
  description: string;
};

export type SampleHit = {
  buffer: AudioBuffer;
  playbackRate: number;
  makeupGain: number;
};

export type SampleLoadStatus = "idle" | "loading" | "ready" | "fallback";

export type SampleLoadProgress = {
  loaded: number;
  total: number;
  status: SampleLoadStatus;
  error: string | null;
};
