import { allocateVoices, supportedControls } from "@/lib/instruments/performance";
import { clampVelocity, type SampleBank } from "@/lib/instruments/sample-bank";
import type { InstrumentCapabilities, InstrumentRenderer, PerformedNote, PerformanceControls } from "@/lib/instruments/types";

export type SamplerProfile = {
  capabilities: InstrumentCapabilities;
  maxVoices: number;
  /** Output level for a single note at full velocity. */
  outputGain: number;
  /** Level difference in dB between velocity 1 and 127. */
  dynamicRangeDb: number;
  attackSeconds: number;
  /** Seconds for a released note to decay by 60 dB. */
  releaseSeconds: (pitch: number) => number;
  highpassHz: number;
};

const SILENCE = 0.001; // -60 dB
const DECAY = Math.log(1 / SILENCE);
const RESTRIKE_SECONDS = 0.12;
const STOP_SECONDS = 0.03;

type Voice = {
  source: AudioBufferSourceNode;
  amp: GainNode;
  pitch: number;
  start: number;
  attackEnd: number;
  peak: number;
  decayAt: number;
  decayFrom: number;
  decaySeconds: number;
  end: number;
  held: boolean;
  sustained: boolean;
};

/** Continuous level curve. Samples are level-matched, so layer changes do not jump in volume. */
export function velocityToGain(velocity: number, rangeDb: number): number {
  const position = (clampVelocity(velocity) - 1) / 126;
  return 10 ** ((-rangeDb * (1 - position) ** 1.4) / 20);
}

function levelAt(voice: Voice, time: number): number {
  if (time <= voice.start) return 0;
  if (time >= voice.decayAt) return voice.decayFrom * Math.exp((-DECAY * (time - voice.decayAt)) / voice.decaySeconds);
  if (time < voice.attackEnd) return (voice.peak * (time - voice.start)) / (voice.attackEnd - voice.start);
  return voice.peak;
}

/** Polyphonic sample player for one track. Works with live and offline audio contexts. */
export class SamplerInstrument implements InstrumentRenderer {
  readonly capabilities: InstrumentCapabilities;
  private readonly input: GainNode;
  private readonly nodes: AudioNode[] = [];
  private voices = new Set<Voice>();
  private pitchMod: ConstantSourceNode | null = null;
  private vibrato: OscillatorNode | null = null;
  private vibratoDepth: GainNode | null = null;
  private pedalDown = false;

  constructor(
    private readonly context: BaseAudioContext,
    output: AudioNode,
    private readonly bank: SampleBank,
    private readonly profile: SamplerProfile,
  ) {
    this.capabilities = profile.capabilities;
    this.input = context.createGain();
    const highpass = context.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = profile.highpassHz;
    highpass.Q.value = -3; // Web Audio Q is in dB; about Butterworth.
    this.input.connect(highpass);
    highpass.connect(output);
    this.nodes.push(this.input, highpass);

    if (this.capabilities.pitchBend || this.capabilities.vibrato) {
      this.pitchMod = context.createConstantSource();
      this.pitchMod.offset.value = 0;
      this.pitchMod.start();
      this.nodes.push(this.pitchMod);
    }
    if (this.capabilities.vibrato && this.pitchMod) {
      this.vibrato = context.createOscillator();
      this.vibratoDepth = context.createGain();
      this.vibratoDepth.gain.value = 0;
      this.vibrato.connect(this.vibratoDepth);
      this.vibratoDepth.connect(this.pitchMod.offset);
      this.vibrato.start();
      this.nodes.push(this.vibrato, this.vibratoDepth);
    }
  }

  setControls(controls: PerformanceControls): void {
    const c = supportedControls(controls, this.capabilities);
    const now = this.context.currentTime;
    this.input.gain.setTargetAtTime(c.expression, now, 0.015);
    this.pitchMod?.offset.setTargetAtTime(c.pitchBendSemitones * 100, now, 0.01);
    this.vibrato?.frequency.setTargetAtTime(c.vibratoRate || 5, now, 0.02);
    this.vibratoDepth?.gain.setTargetAtTime(c.vibratoDepth, now, 0.02);
  }

  /** Schedule a batch of notes. Returns the notes for which no sample was available. */
  schedule(notes: PerformedNote[]): PerformedNote[] {
    const missing: PerformedNote[] = [];
    const playable: { note: PerformedNote; hit: NonNullable<ReturnType<SampleBank["resolve"]>>; end: number }[] = [];
    for (const note of notes) {
      const hit = this.bank.resolve(note.pitch, note.velocity);
      if (!hit) {
        missing.push(note);
        continue;
      }
      const remaining = (hit.buffer.duration - hit.onset) / hit.playbackRate - note.offset;
      if (remaining <= 0.01) continue;
      playable.push({ note, hit, end: Math.min(note.start + remaining, note.release + this.releaseFor(note)) });
    }
    const cuts = allocateVoices(playable.map((p) => p.note), playable.map((p) => p.end), this.profile.maxVoices);
    playable.forEach(({ note, hit, end }, index) => {
      if (cuts[index] <= note.start) return;
      // A tail left ringing from the previous pass gives way to the same key.
      for (const voice of this.voices) {
        if (voice.pitch === note.pitch && voice.start < note.start && voice.end > note.start) this.damp(voice, note.start, RESTRIKE_SECONDS);
      }
      const voice = this.startVoice(note, hit, end);
      if (cuts[index] < voice.end) this.damp(voice, cuts[index], RESTRIKE_SECONDS);
    });
    return missing;
  }

  /** Start a note that lasts until `noteOff`. The sample must already be loaded. */
  noteOn(pitch: number, velocity: number, when = this.context.currentTime): boolean {
    const hit = this.bank.resolve(pitch, velocity);
    if (!hit) return false;
    for (const voice of this.voices) {
      if (voice.pitch === pitch) this.damp(voice, when, RESTRIKE_SECONDS);
    }
    if (this.voices.size >= this.profile.maxVoices) {
      const oldest = this.voices.values().next().value;
      if (oldest) this.damp(oldest, when, STOP_SECONDS);
    }
    const end = when + (hit.buffer.duration - hit.onset) / hit.playbackRate;
    const voice = this.startVoice({ pitch, velocity, start: when, keyUp: end, release: end, offset: 0, articulation: "normal" }, hit, end);
    voice.held = true;
    return true;
  }

  noteOff(pitch: number, when = this.context.currentTime): void {
    for (const voice of this.voices) {
      if (voice.pitch !== pitch || !voice.held) continue;
      voice.held = false;
      if (this.pedalDown) voice.sustained = true;
      else this.damp(voice, when, this.profile.releaseSeconds(pitch));
    }
  }

  setSustainPedal(down: boolean, when = this.context.currentTime): void {
    if (!this.capabilities.sustainPedal) return;
    this.pedalDown = down;
    if (down) return;
    for (const voice of this.voices) {
      if (!voice.sustained) continue;
      voice.sustained = false;
      this.damp(voice, when, this.profile.releaseSeconds(voice.pitch));
    }
  }

  stop(fadeSeconds = STOP_SECONDS): void {
    const now = this.context.currentTime;
    this.pedalDown = false;
    for (const voice of [...this.voices]) {
      if (voice.start >= now) this.kill(voice);
      else this.damp(voice, now, fadeSeconds);
    }
  }

  /** Voices sounding or scheduled. */
  activeVoices(): number {
    return this.voices.size;
  }

  dispose(): void {
    for (const voice of [...this.voices]) this.kill(voice);
    this.pitchMod?.stop();
    this.vibrato?.stop();
    for (const node of this.nodes) node.disconnect();
  }

  private releaseFor(note: PerformedNote): number {
    const base = this.profile.releaseSeconds(note.pitch);
    const undamped = note.pitch >= (this.bank.manifest?.undampedFrom ?? Number.POSITIVE_INFINITY);
    return note.articulation === "staccato" && !undamped ? base * 0.6 : base;
  }

  private startVoice(note: PerformedNote, hit: NonNullable<ReturnType<SampleBank["resolve"]>>, end: number): Voice {
    const source = this.context.createBufferSource();
    source.buffer = hit.buffer;
    source.playbackRate.value = hit.playbackRate;
    if (this.pitchMod && source.detune) this.pitchMod.connect(source.detune);

    const amp = this.context.createGain();
    const peak = this.profile.outputGain * hit.makeupGain * velocityToGain(note.velocity, this.profile.dynamicRangeDb);
    // Entering mid-note needs a longer fade to avoid a click.
    const attack = note.offset > 0 ? 0.02 : this.profile.attackSeconds;
    const voice: Voice = {
      source, amp, pitch: note.pitch, start: note.start, attackEnd: note.start + attack, peak,
      decayAt: Number.POSITIVE_INFINITY, decayFrom: peak, decaySeconds: 1, end, held: false, sustained: false,
    };
    amp.gain.value = 0;
    amp.gain.setValueAtTime(0, note.start);
    amp.gain.linearRampToValueAtTime(peak, voice.attackEnd);
    source.connect(amp);
    amp.connect(this.input);
    this.voices.add(voice);
    source.onended = () => this.free(voice);
    source.start(note.start, hit.onset + note.offset * hit.playbackRate);
    if (note.release < end) this.damp(voice, note.release, this.releaseFor(note));
    else source.stop(end);
    return voice;
  }

  /** Begin an exponential decay at `time`, replacing any later envelope change. */
  private damp(voice: Voice, time: number, seconds: number): void {
    const at = Math.max(time, voice.start);
    if (at >= voice.end) return;
    if (at >= voice.decayAt && voice.decayAt + voice.decaySeconds <= at + seconds) return;
    if (at <= voice.start) {
      this.kill(voice);
      return;
    }
    const from = Math.max(levelAt(voice, at), 0.00001);
    const gain = voice.amp.gain;
    gain.cancelScheduledValues(at);
    if (at < voice.attackEnd) {
      gain.linearRampToValueAtTime(from, at);
      voice.attackEnd = at;
      voice.peak = from;
    } else if (at > voice.decayAt) {
      gain.exponentialRampToValueAtTime(from, at);
    } else {
      gain.setValueAtTime(from, at);
    }
    gain.exponentialRampToValueAtTime(from * SILENCE, at + seconds);
    gain.setValueAtTime(0, at + seconds);
    voice.decayAt = at;
    voice.decayFrom = from;
    voice.decaySeconds = seconds;
    voice.end = Math.min(voice.end, at + seconds);
    voice.source.stop(voice.end + 0.005);
  }

  private kill(voice: Voice): void {
    voice.source.onended = null;
    try {
      voice.source.stop();
    } catch {
      /* already stopped */
    }
    this.free(voice);
  }

  private free(voice: Voice): void {
    if (!this.voices.delete(voice)) return;
    voice.source.onended = null;
    if (this.pitchMod && voice.source.detune) this.pitchMod.disconnect(voice.source.detune);
    voice.source.disconnect();
    voice.amp.disconnect();
  }
}
