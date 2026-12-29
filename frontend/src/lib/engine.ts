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
  private trackGains = new Map<string, GainNode>();
  private trackAnalysers = new Map<string, AnalyserNode>();
  private sources: ScheduledSource[] = [];
  private voices: GainNode[] = [];
  private startedAt = 0;
  private startStep = 0;
  private tempoBpm = 120;
  private looping = true;
  private playGeneration = 0;
  playing = false;

  async ensure(): Promise<AudioContext> {
    if (!this.context) {
      this.context = new AudioContext();
      this.master = this.context.createGain();
      this.master.gain.value = 0.9;
      this.master.connect(this.context.destination);
    }
    if (this.context.state === "suspended") {
      await this.context.resume();
    }
    return this.context;
  }

  applyMix(tracks: StudioTrack[]): void {
    if (!this.context || !this.master) return;
    const anySolo = tracks.some((track) => track.solo);
    for (const track of tracks) {
      const gain = this.trackGain(track.id);
      const audible = !track.muted && (!anySolo || track.solo);
      gain.gain.setTargetAtTime(audible ? track.volume : 0, this.context.currentTime, 0.01);
    }
  }

  async play(options: PlayOptions): Promise<void> {
    const context = await this.ensure();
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
    const gain = this.context.createGain();
    const velocity = Math.max(0.05, note.velocity / 127);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.18 * velocity, when + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    gain.connect(this.trackGain(track.id));
    this.voices.push(gain);

    if (track.instrumentId.includes("drum")) {
      const buffer = this.context.createBuffer(1, Math.floor(this.context.sampleRate * 0.12), this.context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(when);
      source.stop(stopAt);
      this.sources.push({ trackId: track.id, kind: "midi", node: source });
      return;
    }

    const osc = this.context.createOscillator();
    osc.type = oscillatorType(track.instrumentId);
    osc.frequency.value = midiToFreq(note.pitch);
    osc.connect(gain);
    osc.start(when);
    osc.stop(stopAt);
    this.sources.push({ trackId: track.id, kind: "midi", node: osc });
  }

  private scheduleTake(take: EngineTake, playhead: number, stepSeconds: number, windowSeconds: number): void {
    if (!this.context) return;
    const startOffset = (take.startStep - playhead) * stepSeconds;
    const bufferOffset = startOffset < 0 ? -startOffset : 0;
    if (bufferOffset >= take.buffer.duration) return;
    if (startOffset >= windowSeconds) return;

    const source = this.context.createBufferSource();
    source.buffer = take.buffer;
    source.connect(this.trackGain(take.trackId));
    const when = this.context.currentTime + Math.max(0, startOffset);
    source.start(when, bufferOffset);
    this.sources.push({ trackId: take.trackId, kind: "audio", node: source });
  }

  private stopSources(): void {
    for (const source of this.sources) {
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
    }
    for (const voice of this.voices) {
      try {
        voice.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.sources = [];
    this.voices = [];
  }
}

export const studioEngine = new StudioEngine();

if (typeof window !== "undefined") {
  (window as Window & { hum2musicEngine?: StudioEngine }).hum2musicEngine = studioEngine;
}
