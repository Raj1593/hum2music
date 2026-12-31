import { BEATS_PER_BAR, PIANO_HIGH, PIANO_LOW, STEPS_PER_BEAT, type MidiNote } from "@/lib/studio";

export type SnapResolution = "bar" | "half" | "quarter" | "eighth" | "sixteenth" | "off";

export const SNAP_OPTIONS: Array<{ id: SnapResolution; label: string; steps: number }> = [
  { id: "bar", label: "Bar", steps: BEATS_PER_BAR * STEPS_PER_BEAT },
  { id: "half", label: "Half note", steps: (BEATS_PER_BAR * STEPS_PER_BEAT) / 2 },
  { id: "quarter", label: "Quarter note", steps: STEPS_PER_BEAT },
  { id: "eighth", label: "Eighth note", steps: STEPS_PER_BEAT / 2 },
  { id: "sixteenth", label: "Sixteenth note", steps: 1 },
  { id: "off", label: "Off", steps: 0 },
];

export function snapValue(value: number, snap: SnapResolution): number {
  const option = SNAP_OPTIONS.find((item) => item.id === snap);
  if (!option || option.steps <= 0) return value;
  return Math.round(value / option.steps) * option.steps;
}

export function clampNote(note: MidiNote, maxSteps?: number): MidiNote {
  const pitch = Math.max(PIANO_LOW, Math.min(PIANO_HIGH, Math.round(note.pitch)));
  const limit = typeof maxSteps === "number" && Number.isFinite(maxSteps) ? Math.max(0.25, maxSteps) : Number.POSITIVE_INFINITY;
  const startStep = Math.max(0, Math.min(limit - 0.25, Number.isFinite(note.startStep) ? note.startStep : 0));
  const durationSteps = Math.max(0.25, Math.min(limit - startStep, Number.isFinite(note.durationSteps) ? note.durationSteps : 0.25));
  const velocity = Math.max(1, Math.min(127, Math.round(note.velocity)));
  return { ...note, pitch, startStep, durationSteps, velocity };
}

export function cloneNotes(notes: MidiNote[]): MidiNote[] {
  return notes.map((note) => ({ ...note }));
}
