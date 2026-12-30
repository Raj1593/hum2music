import { clampVelocity } from "@/lib/instruments/sample-bank";
import {
  ARTICULATIONS,
  type Articulation,
  type InstrumentCapabilities,
  type PedalSpan,
  type PerformedNote,
  type PerformanceControls,
  type TrackPerformance,
} from "@/lib/instruments/types";
import type { MidiNote } from "@/lib/studio";

export const NO_CAPABILITIES: InstrumentCapabilities = {
  velocityLayers: 0,
  articulations: ["normal"],
  sustainPedal: false,
  expression: false,
  vibrato: false,
  pitchBend: false,
};

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** Keep only well-formed controls that the instrument supports. Stored sessions are untrusted input. */
export function supportedControls(controls: TrackPerformance | undefined, caps: InstrumentCapabilities): Required<PerformanceControls> {
  const c = controls ?? {};
  const articulation = c.articulation && ARTICULATIONS.includes(c.articulation) && caps.articulations.includes(c.articulation) ? c.articulation : "normal";
  return {
    articulation,
    expression: caps.expression ? finite(c.expression, 1, 0, 1) : 1,
    sustain: caps.sustainPedal && c.sustain === true,
    pitchBendSemitones: caps.pitchBend ? finite(c.pitchBendSemitones, 0, -24, 24) : 0,
    vibratoDepth: caps.vibrato ? finite(c.vibratoDepth, 0, 0, 200) : 0,
    vibratoRate: caps.vibrato ? finite(c.vibratoRate, 5.5, 0.5, 12) : 0,
  };
}

function pedalSpans(controls: TrackPerformance | undefined, caps: InstrumentCapabilities, end: number): PedalSpan[] {
  if (!caps.sustainPedal || !Array.isArray(controls?.pedal)) return [];
  return controls.pedal
    .filter((span) => span && Number.isFinite(span.startStep) && Number.isFinite(span.endStep) && span.endStep > span.startStep)
    .map((span) => ({ startStep: span.startStep, endStep: Math.min(end, span.endStep) }))
    .sort((a, b) => a.startStep - b.startStep);
}

export type PerformanceWindow = {
  /** Audio clock time at which `fromStep` sounds. */
  origin: number;
  fromStep: number;
  endStep: number;
  secondsPerStep: number;
};

const MIN_NOTE = 0.04;

/** Turn written notes into timed, articulated notes for one pass of the transport. */
export function performNotes(
  notes: MidiNote[],
  controls: TrackPerformance | undefined,
  caps: InstrumentCapabilities,
  window: PerformanceWindow,
): PerformedNote[] {
  const { origin, fromStep, endStep, secondsPerStep } = window;
  const global = supportedControls(controls, caps);
  const spans = pedalSpans(controls, caps, endStep);
  const time = (step: number) => origin + (step - fromStep) * secondsPerStep;

  const written = notes
    .filter((n) => n && Number.isFinite(n.pitch) && Number.isFinite(n.startStep) && Number.isFinite(n.durationSteps))
    .filter((n) => n.startStep < endStep && n.durationSteps > 0)
    .sort((a, b) => a.startStep - b.startStep || a.pitch - b.pitch);
  const onsets = [...new Set(written.map((n) => n.startStep))];

  const performed: PerformedNote[] = [];
  let onsetIndex = 0;
  for (const note of written) {
    while (onsetIndex < onsets.length && onsets[onsetIndex] <= note.startStep) onsetIndex += 1;
    const nextOnset = onsets[onsetIndex];
    const articulation: Articulation =
      note.articulation && caps.articulations.includes(note.articulation) ? note.articulation : global.articulation;

    let length = Math.max(MIN_NOTE / secondsPerStep, note.durationSteps);
    let velocity = clampVelocity(note.velocity);
    if (articulation === "staccato") {
      length = Math.max(MIN_NOTE / secondsPerStep, Math.min(length * 0.4, 0.18 / secondsPerStep));
    } else if (articulation === "legato" && nextOnset !== undefined) {
      // Join notes separated by at most an eighth note, with a slight overlap.
      const gap = nextOnset - (note.startStep + length);
      if (gap >= -0.5 && gap <= 2) length = nextOnset - note.startStep + 0.06 / secondsPerStep;
    } else if (articulation === "accent") {
      velocity = clampVelocity(velocity + 22);
    }

    const keyUp = Math.min(endStep, note.startStep + length);
    let release = keyUp;
    if (global.sustain) release = endStep;
    else {
      for (const span of spans) {
        if (span.startStep <= release && release < span.endStep) release = span.endStep;
      }
    }
    if (release <= fromStep) continue;
    performed.push({
      pitch: Math.max(0, Math.min(127, note.pitch)),
      velocity,
      start: time(Math.max(fromStep, note.startStep)),
      keyUp: time(Math.max(fromStep, keyUp)),
      release: time(release),
      offset: Math.max(0, (fromStep - note.startStep) * secondsPerStep),
      articulation,
    });
  }
  return performed;
}

/**
 * Decide when each voice must give way: when the same key is struck again, or
 * when the polyphony limit is reached. Returns a cut-off time per note.
 * `ends[i]` is when note i would fall silent on its own.
 */
export function allocateVoices(notes: PerformedNote[], ends: number[], maxVoices: number): number[] {
  const cut = notes.map(() => Number.POSITIVE_INFINITY);
  let active: number[] = [];
  notes.forEach((note, index) => {
    active = active.filter((other) => ends[other] > note.start);
    active = active.filter((other) => {
      if (notes[other].pitch !== note.pitch) return true;
      cut[other] = note.start;
      return false;
    });
    while (active.length >= maxVoices) {
      // Prefer a voice already in its release, then the oldest.
      const released = active.findIndex((other) => notes[other].release <= note.start);
      const [victim] = active.splice(released === -1 ? 0 : released, 1);
      cut[victim] = note.start;
    }
    active.push(index);
  });
  return cut;
}
