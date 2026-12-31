import { performNotes } from "@/lib/instruments/performance";
import type { SamplerInstrument } from "@/lib/instruments/sampler";
import type { PerformanceControls, SampleLoadProgress, SampleRequest, TrackPerformance } from "@/lib/instruments/types";
import { describePianoProgress, isPianoInstrument, PIANO_PROFILE, pianoSampler, type PianoSampleStatus } from "@/lib/piano-sampler";
import {
  STEPS_PER_BEAT,
  TOTAL_STEPS,
  arrangementStepsForContent,
  isAudioTrack,
  isMidiTrack,
  trackAudible,
  type MidiNote,
  type StudioTrack,
} from "@/lib/studio";

export type EngineTake = {
  id: string;
  trackId: string;
  startStep: number;
  buffer: AudioBuffer;
};

type PlayOptions = {
  tempoBpm: number;
  playhead: number;
  looping: boolean;
  tracks: StudioTrack[];
  notesByTrack: Record<string, MidiNote[]>;
  takes: EngineTake[];
  arrangementSteps?: number;
  /** Let release tails from the previous pass ring into this one. */
  keepTails?: boolean;
};

export type TrackPlaybackInspect = {
  trackId: string;
  kind: "midi" | "audio";
  gain: number;
  midiSources: number;
  audioSources: number;
  rms: number;
};

type ScheduledSource = {
  trackId: string;
  kind: "midi" | "audio";
  node: AudioScheduledSourceNode;
  voice: GainNode;
};

/** Lead time so the first events of a pass start together. */
const START_DELAY = 0.03;

function midiToFreq(pitch: number): number {
  return 440 * 2 ** ((pitch - 69) / 12);
}

function secondsPerStep(tempoBpm: number): number {
  return 60 / tempoBpm / STEPS_PER_BEAT;
}

function oscillatorType(instrumentId: string): OscillatorType {
  if (instrumentId.includes("bass")) return "sine";
  if (instrumentId.includes("sax") || instrumentId.includes("string")) return "sawtooth";
  if (instrumentId.includes("guitar")) return "triangle";
  if (instrumentId.includes("electric")) return "sine";
  return "triangle";
}

function rmsOf(analyser: AnalyserNode | null | undefined): number {
  if (!analyser) return 0;
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  let sum = 0;
  for (const value of data) sum += value * value;
  return Math.sqrt(sum / data.length);
}

export class StudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private trackGains = new Map<string, GainNode>();
  private trackAnalysers = new Map<string, AnalyserNode>();
  private instruments = new Map<string, SamplerInstrument>();
  private preview: SamplerInstrument | null = null;
  private pianoRequests: SampleRequest[] = [];
  private sources: ScheduledSource[] = [];
  private startedAt = 0;
  private startStep = 0;
  private tempoBpm = 120;
  private looping = true;
  private arrangementSteps = TOTAL_STEPS;
  private playGeneration = 0;
  private masterVolume = 0.86;
  playing = false;
  performanceControls: PerformanceControls = { articulation: "normal", expression: 1 };

  /** Build the output graph without waiting for permission to play audio. */
  private graph(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
      this.master = this.context.createGain();
      this.master.gain.value = this.masterVolume;
      this.compressor = this.context.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 3.2;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.18;
      this.master.connect(this.compressor);
      this.masterAnalyser = this.context.createAnalyser();
      this.masterAnalyser.fftSize = 512;
      this.compressor.connect(this.masterAnalyser);
      this.masterAnalyser.connect(this.context.destination);
    }
    return this.context;
  }

  async ensure(): Promise<AudioContext> {
    const context = this.graph();
    if (context.state === "suspended") {
      await context.resume();
    }
    return context;
  }

  get pianoStatus(): PianoSampleStatus {
    return pianoSampler.progress.status;
  }

  pianoProgress(): SampleLoadProgress {
    return pianoSampler.progress;
  }

  subscribePiano(listener: () => void): () => void {
    return pianoSampler.subscribe(listener);
  }

  /** Load the piano samples a session needs. Works before any user interaction. */
  async preloadPiano(tracks: StudioTrack[] = [], notesByTrack: Record<string, MidiNote[]> = {}): Promise<PianoSampleStatus> {
    this.pianoRequests = this.requestsFor(tracks, notesByTrack);
    return pianoSampler.load(this.pianoRequests);
  }

  retryPiano(): Promise<PianoSampleStatus> {
    return pianoSampler.retry(this.pianoRequests);
  }

  pianoProgressLabel(): string {
    return describePianoProgress(pianoSampler.progress);
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (!this.context || !this.master) return;
    this.master.gain.setTargetAtTime(this.masterVolume, this.context.currentTime, 0.02);
  }

  applyMix(tracks: StudioTrack[]): void {
    if (!this.context || !this.master) return;
    for (const track of tracks) {
      const level = trackAudible(track, tracks) ? track.volume : 0;
      const existing = this.trackGains.get(track.id);
      // A new track starts at its level so a muted track cannot leak sound.
      if (existing) existing.gain.setTargetAtTime(level, this.context.currentTime, 0.02);
      else this.trackGain(track.id).gain.value = level;
    }
  }

  async play(options: PlayOptions): Promise<void> {
    // Claim the transport before waiting, so stopping during loading cancels this start.
    const generation = ++this.playGeneration;
    const context = await this.ensure();
    const requests = this.requestsFor(options.tracks, options.notesByTrack);
    if (requests.length > 0) {
      this.pianoRequests = requests;
      await pianoSampler.load(requests);
    }
    if (generation !== this.playGeneration) return;

    this.stopSources();
    for (const [trackId, instrument] of this.instruments) {
      const track = options.tracks.find((item) => item.id === trackId);
      if (!options.keepTails || !track || !usesPiano(track)) instrument.stop();
    }
    this.tempoBpm = options.tempoBpm;
    this.looping = options.looping;
    this.arrangementSteps = resolveArrangementSteps(options.arrangementSteps, options.notesByTrack, options.takes, options.tempoBpm);
    this.startStep = options.playhead;
    this.startedAt = context.currentTime + START_DELAY;
    this.playing = true;
    this.applyMix(options.tracks);

    const stepSeconds = secondsPerStep(options.tempoBpm);
    const remainingSteps = Math.max(0, this.arrangementSteps - options.playhead);
    const windowSeconds = remainingSteps * stepSeconds;
    const tracksById = new Map(options.tracks.map((track) => [track.id, track]));

    for (const track of options.tracks) {
      if (!isMidiTrack(track)) continue;
      const notes = options.notesByTrack[track.id] ?? [];
      if (usesPiano(track)) {
        this.schedulePiano(context, track, notes, options.playhead, stepSeconds, windowSeconds, this.arrangementSteps);
        continue;
      }
      for (const note of notes) {
        this.scheduleNote(track, note, options.playhead, stepSeconds, windowSeconds);
      }
    }

    for (const take of options.takes) {
      const track = tracksById.get(take.trackId);
      if (!track || !isAudioTrack(track)) continue;
      this.scheduleTake(take, options.playhead, stepSeconds, windowSeconds);
    }
  }

  pause(): number {
    const playhead = this.currentPlayhead();
    this.halt();
    this.startStep = playhead;
    return playhead;
  }

  stop(): void {
    this.halt();
    this.startStep = 0;
  }

  /** End a pass that reached the end of the arrangement, letting release tails finish. */
  finish(): void {
    this.playGeneration += 1;
    this.stopSources();
    this.playing = false;
    this.startStep = 0;
  }

  currentPlayhead(): number {
    if (!this.context || !this.playing) return this.startStep;
    const elapsed = Math.max(0, this.context.currentTime - this.startedAt);
    return this.startStep + elapsed / secondsPerStep(this.tempoBpm);
  }

  hasReachedEnd(): boolean {
    return this.playing && !this.looping && this.currentPlayhead() >= this.arrangementSteps - 0.001;
  }

  masterRms(): number {
    return rmsOf(this.masterAnalyser);
  }

  inspect(tracks: StudioTrack[] = []): TrackPlaybackInspect[] {
    return tracks.map((track) => ({
      trackId: track.id,
      kind: isAudioTrack(track) ? "audio" : "midi",
      gain: this.trackGains.get(track.id)?.gain.value ?? 0,
      midiSources:
        this.sources.filter((source) => source.trackId === track.id && source.kind === "midi").length +
        (this.instruments.get(track.id)?.activeVoices() ?? 0),
      audioSources: this.sources.filter((source) => source.trackId === track.id && source.kind === "audio").length,
      rms: rmsOf(this.trackAnalysers.get(track.id)),
    }));
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.graph().decodeAudioData(data.slice(0));
  }

  async previewInstrument(instrumentId: string): Promise<void> {
    const context = await this.ensure();
    if (isPianoInstrument(instrumentId)) {
      const chord = [60, 64, 67].map((pitch) => ({ pitch, velocity: 90 }));
      await pianoSampler.load([...this.pianoRequests, ...chord]);
      this.preview ??= pianoSampler.createInstrument(context, this.master ?? context.destination);
      this.preview.stop();
      const start = context.currentTime + START_DELAY;
      const missing = this.preview.schedule(
        chord.map((note, index) => ({
          ...note,
          start: start + index * 0.12,
          keyUp: start + 1.4,
          release: start + 1.4,
          offset: 0,
          articulation: "normal" as const,
        })),
      );
      if (missing.length === 0) return;
    }

    const now = context.currentTime;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.2, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);
    gain.connect(context.destination);

    if (instrumentId.includes("drum")) {
      const buffer = context.createBuffer(1, context.sampleRate * 0.2, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(now);
      source.stop(now + 0.2);
      return;
    }

    const osc = context.createOscillator();
    osc.type = oscillatorType(instrumentId);
    osc.frequency.value = instrumentId.includes("bass") ? 110 : 261.63;
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.7);
  }

  dispose(): void {
    this.stop();
    this.instruments.forEach((instrument) => instrument.dispose());
    this.instruments.clear();
    this.preview?.dispose();
    this.preview = null;
    void this.context?.close();
    this.context = null;
    this.master = null;
    this.compressor = null;
    this.masterAnalyser = null;
    this.trackGains.clear();
    this.trackAnalysers.clear();
  }

  private halt(): void {
    this.playGeneration += 1;
    this.stopSources();
    this.instruments.forEach((instrument) => instrument.stop());
    this.playing = false;
  }

  private performanceFor(track: StudioTrack): TrackPerformance {
    return { ...this.performanceControls, ...(track.performance ?? {}) };
  }

  private requestsFor(tracks: StudioTrack[], notesByTrack: Record<string, MidiNote[]>): SampleRequest[] {
    const endStep = resolveArrangementSteps(undefined, notesByTrack, [], this.tempoBpm);
    return tracks.filter(usesPiano).flatMap((track) =>
      performNotes(notesByTrack[track.id] ?? [], this.performanceFor(track), PIANO_PROFILE.capabilities, {
        origin: 0,
        fromStep: 0,
        endStep,
        secondsPerStep: 0.125,
      }).map(({ pitch, velocity }) => ({ pitch, velocity })),
    );
  }

  private trackGain(trackId: string): GainNode {
    const existing = this.trackGains.get(trackId);
    if (existing) return existing;
    if (!this.context || !this.master) {
      throw new Error("Audio engine is not ready");
    }
    const gain = this.context.createGain();
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 512;
    gain.connect(analyser);
    analyser.connect(this.master);
    this.trackGains.set(trackId, gain);
    this.trackAnalysers.set(trackId, analyser);
    return gain;
  }

  private schedulePiano(
    context: AudioContext,
    track: StudioTrack,
    notes: MidiNote[],
    playhead: number,
    stepSeconds: number,
    windowSeconds: number,
    arrangementSteps: number,
  ): void {
    if (notes.length === 0) return;
    let instrument = this.instruments.get(track.id);
    if (!instrument) {
      instrument = pianoSampler.createInstrument(context, this.trackGain(track.id));
      this.instruments.set(track.id, instrument);
    }
    const controls = this.performanceFor(track);
    instrument.setControls(controls);
    const missing = instrument.schedule(
      performNotes(notes, controls, instrument.capabilities, {
        origin: this.startedAt,
        fromStep: playhead,
        endStep: arrangementSteps,
        secondsPerStep: stepSeconds,
      }),
    );
    // Only notes with no usable sample fall back to the synth.
    for (const note of missing) {
      const startStep = playhead + (note.start - this.startedAt) / stepSeconds;
      const durationSteps = (note.release - note.start) / stepSeconds;
      this.scheduleNote(track, { id: "", pitch: note.pitch, velocity: note.velocity, startStep, durationSteps }, playhead, stepSeconds, windowSeconds);
    }
  }

  private scheduleNote(
    track: StudioTrack,
    note: MidiNote,
    playhead: number,
    stepSeconds: number,
    windowSeconds: number,
  ): void {
    if (!this.context || !isMidiTrack(track)) return;
    const startOffset = (note.startStep - playhead) * stepSeconds;
    const duration = Math.max(0.05, note.durationSteps * stepSeconds);
    if (startOffset + duration <= 0 || startOffset >= windowSeconds) return;

    const when = this.startedAt + Math.max(0, startOffset);
    const stopAt = this.startedAt + Math.min(windowSeconds, startOffset + duration);
    const release = 0.08;
    const peak = Math.max(0.05, note.velocity / 127) * 0.28;
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(peak, when + 0.012);
    gain.gain.setValueAtTime(peak, Math.max(when + 0.013, stopAt - 0.01));
    gain.gain.exponentialRampToValueAtTime(0.0001, stopAt + release);
    gain.connect(this.trackGain(track.id));

    if (track.instrumentId.includes("drum")) {
      const buffer = this.context.createBuffer(1, Math.floor(this.context.sampleRate * 0.12), this.context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      this.attachSource(track.id, "midi", source, gain);
      source.start(when);
      source.stop(stopAt);
      return;
    }

    const osc = this.context.createOscillator();
    osc.type = oscillatorType(track.instrumentId);
    osc.frequency.value = midiToFreq(note.pitch);
    osc.connect(gain);
    this.attachSource(track.id, "midi", osc, gain);
    osc.start(when);
    osc.stop(stopAt + release);
  }

  private scheduleTake(take: EngineTake, playhead: number, stepSeconds: number, windowSeconds: number): void {
    if (!this.context) return;
    const startOffset = (take.startStep - playhead) * stepSeconds;
    const bufferOffset = startOffset < 0 ? -startOffset : 0;
    if (bufferOffset >= take.buffer.duration) return;
    if (startOffset >= windowSeconds) return;

    const source = this.context.createBufferSource();
    const voice = this.context.createGain();
    voice.gain.value = 1;
    source.buffer = take.buffer;
    source.connect(voice);
    voice.connect(this.trackGain(take.trackId));
    this.attachSource(take.trackId, "audio", source, voice);
    const when = this.startedAt + Math.max(0, startOffset);
    source.start(when, bufferOffset);
  }

  private attachSource(trackId: string, kind: "midi" | "audio", node: AudioScheduledSourceNode, voice: GainNode): void {
    const entry: ScheduledSource = { trackId, kind, node, voice };
    this.sources.push(entry);
    node.onended = () => {
      this.releaseSource(entry);
    };
  }

  private releaseSource(entry: ScheduledSource): void {
    try {
      entry.node.disconnect();
    } catch {
      /* already disconnected */
    }
    try {
      entry.voice.disconnect();
    } catch {
      /* already disconnected */
    }
    this.sources = this.sources.filter((source) => source !== entry);
  }

  private stopSources(): void {
    const current = this.sources;
    this.sources = [];
    for (const source of current) {
      source.node.onended = null;
      try {
        source.node.stop();
      } catch {
        /* already stopped */
      }
      try {
        source.node.disconnect();
      } catch {
        /* already disconnected */
      }
      try {
        source.voice.disconnect();
      } catch {
        /* already disconnected */
      }
    }
  }
}

function usesPiano(track: StudioTrack): boolean {
  return isMidiTrack(track) && isPianoInstrument(track.instrumentId);
}

function resolveArrangementSteps(
  requested: number | undefined,
  notesByTrack: Record<string, MidiNote[]>,
  takes: EngineTake[],
  tempoBpm: number,
): number {
  if (typeof requested === "number" && Number.isFinite(requested) && requested > 0) {
    return Math.max(TOTAL_STEPS, requested);
  }
  let end = 0;
  for (const notes of Object.values(notesByTrack)) {
    for (const note of notes ?? []) {
      end = Math.max(end, note.startStep + note.durationSteps);
    }
  }
  const stepSeconds = 60 / tempoBpm / STEPS_PER_BEAT;
  for (const take of takes) {
    end = Math.max(end, take.startStep + take.buffer.duration / stepSeconds);
  }
  return arrangementStepsForContent(end);
}

export const studioEngine = new StudioEngine();

if (typeof window !== "undefined") {
  (window as Window & { hum2musicEngine?: StudioEngine }).hum2musicEngine = studioEngine;
}
