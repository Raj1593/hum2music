import { pianoSampler, isPianoInstrument, velocityGain, type PianoSampleStatus } from "@/lib/piano-sampler";
import type { PerformanceControls } from "@/lib/instruments/types";
import { STEPS_PER_BEAT, TOTAL_STEPS, isAudioTrack, isMidiTrack, type MidiNote, type StudioTrack } from "@/lib/studio";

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
  extra?: GainNode;
};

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

export class StudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private trackGains = new Map<string, GainNode>();
  private trackAnalysers = new Map<string, AnalyserNode>();
  private sources: ScheduledSource[] = [];
  private startedAt = 0;
  private startStep = 0;
  private tempoBpm = 120;
  private looping = true;
  private playGeneration = 0;
  private masterVolume = 0.86;
  pianoStatus: PianoSampleStatus = "idle";
  pianoError: string | null = null;
  pianoLoaded = 0;
  pianoTotal = 49;
  playing = false;
  performanceControls: PerformanceControls = { articulation: "normal", expression: 1 };

  async ensure(): Promise<AudioContext> {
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
    if (this.context.state === "suspended") {
      await this.context.resume();
    }
    return this.context;
  }

  async preloadPiano(): Promise<PianoSampleStatus> {
    const context = await this.ensure();
    this.pianoStatus = "loading";
    const status = await pianoSampler.load(context);
    this.pianoStatus = status;
    this.pianoError = pianoSampler.error;
    this.pianoLoaded = pianoSampler.loaded;
    this.pianoTotal = pianoSampler.total;
    return status;
  }

  pianoProgressLabel(): string {
    this.pianoLoaded = pianoSampler.loaded;
    this.pianoTotal = pianoSampler.total;
    if (this.pianoStatus === "loading" || pianoSampler.status === "loading") {
      return `Loading piano samples ${this.pianoLoaded}/${this.pianoTotal}…`;
    }
    if (this.pianoStatus === "ready") return "Piano samples ready.";
    if (this.pianoStatus === "fallback") {
      return this.pianoError ?? "Piano samples unavailable. Using fallback synth.";
    }
    return "Piano samples idle.";
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (!this.context || !this.master) return;
    this.master.gain.setTargetAtTime(this.masterVolume, this.context.currentTime, 0.02);
  }

  applyMix(tracks: StudioTrack[]): void {
    if (!this.context || !this.master) return;
    const anySolo = tracks.some((track) => track.solo);
    for (const track of tracks) {
      const gain = this.trackGain(track.id);
      const audible = !track.muted && (!anySolo || track.solo);
      gain.gain.setTargetAtTime(audible ? track.volume : 0, this.context.currentTime, 0.02);
    }
  }

  async play(options: PlayOptions): Promise<void> {
    const context = await this.ensure();
    if (this.pianoStatus === "idle" || this.pianoStatus === "loading") {
      await this.preloadPiano();
    }
    const generation = ++this.playGeneration;
    this.stopSources();
    this.tempoBpm = options.tempoBpm;
    this.looping = options.looping;
    this.startStep = options.playhead;
    this.startedAt = context.currentTime;
    this.playing = true;
    this.applyMix(options.tracks);

    const stepSeconds = secondsPerStep(options.tempoBpm);
    const remainingSteps = Math.max(0, TOTAL_STEPS - options.playhead);
    const windowSeconds = remainingSteps * stepSeconds;
    const tracksById = new Map(options.tracks.map((track) => [track.id, track]));

    for (const track of options.tracks) {
      this.trackGain(track.id);
      if (!isMidiTrack(track)) continue;
      const notes = options.notesByTrack[track.id] ?? [];
      for (const note of notes) {
        this.scheduleNote(track, note, options.playhead, stepSeconds, windowSeconds);
      }
    }

    for (const take of options.takes) {
      const track = tracksById.get(take.trackId);
      if (!track || !isAudioTrack(track)) continue;
      this.scheduleTake(take, options.playhead, stepSeconds, windowSeconds);
    }

    if (generation !== this.playGeneration) {
      this.stopSources();
    }
  }

  pause(): number {
    const playhead = this.currentPlayhead();
    this.playGeneration += 1;
    this.stopSources();
    this.playing = false;
    this.startStep = playhead;
    return playhead;
  }

  stop(): void {
    this.playGeneration += 1;
    this.stopSources();
    this.playing = false;
    this.startStep = 0;
  }

  currentPlayhead(): number {
    if (!this.context || !this.playing) return this.startStep;
    const elapsed = this.context.currentTime - this.startedAt;
    return this.startStep + elapsed / secondsPerStep(this.tempoBpm);
  }

  hasReachedEnd(): boolean {
    return this.playing && !this.looping && this.currentPlayhead() >= TOTAL_STEPS - 0.001;
  }

  masterRms(): number {
    if (!this.masterAnalyser) return 0;
    const data = new Uint8Array(this.masterAnalyser.fftSize);
    this.masterAnalyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const value of data) {
      const centered = (value - 128) / 128;
      sum += centered * centered;
    }
    return Math.sqrt(sum / data.length);
  }

  inspect(tracks: StudioTrack[] = []): TrackPlaybackInspect[] {
    return tracks.map((track) => {
      const analyser = this.trackAnalysers.get(track.id);
      const gain = this.trackGains.get(track.id);
      let rms = 0;
      if (analyser) {
        const data = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const value of data) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
        rms = Math.sqrt(sum / data.length);
      }
      return {
        trackId: track.id,
        kind: isAudioTrack(track) ? "audio" : "midi",
        gain: gain?.gain.value ?? 0,
        midiSources: this.sources.filter((source) => source.trackId === track.id && source.kind === "midi").length,
        audioSources: this.sources.filter((source) => source.trackId === track.id && source.kind === "audio").length,
        rms,
      };
    });
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    const context = await this.ensure();
    return context.decodeAudioData(data.slice(0));
  }

  async previewInstrument(instrumentId: string): Promise<void> {
    const context = await this.ensure();
    if (isPianoInstrument(instrumentId)) {
      await this.preloadPiano();
      const sample = pianoSampler.resolve(60);
      if (sample) {
        const now = context.currentTime;
        const gain = context.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(velocityGain(96), now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.1);
        const makeup = context.createGain();
        makeup.gain.value = sample.makeupGain;
        makeup.connect(gain);
        gain.connect(this.master ?? context.destination);
        const source = context.createBufferSource();
        source.buffer = sample.buffer;
        source.playbackRate.value = sample.playbackRate;
        source.connect(makeup);
        source.onended = () => {
          source.disconnect();
          makeup.disconnect();
          gain.disconnect();
        };
        source.start(now);
        source.stop(now + 1.15);
        source.onended = () => {
          source.disconnect();
          gain.disconnect();
        };
        return;
      }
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
    void this.context?.close();
    this.context = null;
    this.master = null;
    this.compressor = null;
    this.masterAnalyser = null;
    this.trackGains.clear();
    this.trackAnalysers.clear();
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

    const when = this.context.currentTime + Math.max(0, startOffset);
    const stopAt = this.context.currentTime + Math.min(windowSeconds, startOffset + duration);
    const sample = isPianoInstrument(track.instrumentId) ? pianoSampler.resolve(note.pitch) : null;
    const release = isPianoInstrument(track.instrumentId) ? 0.28 : 0.08;
    const peak = Math.min(
      0.95,
      sample
        ? velocityGain(note.velocity)
        : isPianoInstrument(track.instrumentId)
          ? velocityGain(note.velocity)
          : Math.max(0.05, note.velocity / 127) * 0.28,
    );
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

    if (sample) {
      const makeup = this.context.createGain();
      makeup.gain.value = sample.makeupGain;
      const source = this.context.createBufferSource();
      source.buffer = sample.buffer;
      source.playbackRate.value = sample.playbackRate;
      source.connect(makeup);
      makeup.connect(gain);
      this.attachSource(track.id, "midi", source, gain, makeup);
      source.start(when);
      source.stop(Math.min(stopAt + release, when + sample.buffer.duration / sample.playbackRate));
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
    const when = this.context.currentTime + Math.max(0, startOffset);
    source.start(when, bufferOffset);
  }

  private attachSource(
    trackId: string,
    kind: "midi" | "audio",
    node: AudioScheduledSourceNode,
    voice: GainNode,
    extra?: GainNode,
  ): void {
    const entry: ScheduledSource = { trackId, kind, node, voice, extra };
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
    if (entry.extra) {
      try {
        entry.extra.disconnect();
      } catch {
        /* already disconnected */
      }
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
      if (source.extra) {
        try {
          source.extra.disconnect();
        } catch {
          /* already disconnected */
        }
      }
    }
  }
}

export const studioEngine = new StudioEngine();

if (typeof window !== "undefined") {
  (window as Window & { hum2musicEngine?: StudioEngine }).hum2musicEngine = studioEngine;
}
