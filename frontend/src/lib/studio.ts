import type { Articulation, TrackPerformance } from "@/lib/instruments/types";

export const BEATS_PER_BAR = 4;
export const STEPS_PER_BEAT = 4;
export const STEPS_PER_BAR = BEATS_PER_BAR * STEPS_PER_BEAT;
/** Existing projects open as 4 bars. Longer content grows the arrangement. */
export const MIN_ARRANGEMENT_BARS = 4;
export const ARRANGEMENT_BARS = MIN_ARRANGEMENT_BARS;
export const TOTAL_STEPS = ARRANGEMENT_BARS * STEPS_PER_BAR;
export const PIANO_LOW = 36; // C2
export const PIANO_HIGH = 96; // C7
export const TRACK_LANE_HEIGHT = 92;
/** Matches the backend analysis ceiling so extracted phrases can be placed in full. */
export const MAX_AUDIO_SECONDS = 60;
export const MIN_TEMPO_BPM = 40;
export const MAX_TEMPO_BPM = 240;

export type StudioClip = {
  id: string;
  startStep: number;
  lengthSteps: number;
  label: string;
  kind: "audio" | "midi" | "empty";
};

export type TrackKind = "midi" | "audio";

export type StudioTrack = {
  id: string;
  name: string;
  instrumentId: string;
  kind: TrackKind;
  color: string;
  muted: boolean;
  solo: boolean;
  armed: boolean;
  volume: number;
  clips: StudioClip[];
  performance?: TrackPerformance;
};

export type MidiNote = {
  id: string;
  pitch: number;
  startStep: number;
  durationSteps: number;
  velocity: number;
  confidence?: number;
  uncertain?: boolean;
  articulation?: Articulation;
};

export const TRACK_COLORS = ["#f59e0b", "#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#f97316"];

export function midiName(pitch: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const octave = Math.floor(pitch / 12) - 1;
  return `${names[pitch % 12]}${octave}`;
}

export function isBlackKey(pitch: number): boolean {
  return [1, 3, 6, 8, 10].includes(pitch % 12);
}

export function formatTimecode(step: number, tempoBpm: number): string {
  const seconds = (step / STEPS_PER_BEAT) * (60 / tempoBpm);
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const frames = Math.floor((seconds % 1) * 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(frames).padStart(2, "0")}`;
}

export function clampTempo(tempoBpm: number): number {
  if (!Number.isFinite(tempoBpm)) return 120;
  return Math.min(MAX_TEMPO_BPM, Math.max(MIN_TEMPO_BPM, tempoBpm));
}

export function secondsPerStep(tempoBpm: number): number {
  return 60 / clampTempo(tempoBpm) / STEPS_PER_BEAT;
}

export function barsForSteps(steps: number): number {
  const safe = Number.isFinite(steps) ? Math.max(0, steps) : 0;
  return Math.max(MIN_ARRANGEMENT_BARS, Math.ceil(safe / STEPS_PER_BAR) || MIN_ARRANGEMENT_BARS);
}

export function arrangementStepsForContent(contentEndStep: number): number {
  return barsForSteps(contentEndStep) * STEPS_PER_BAR;
}

export function takeLengthSteps(durationSeconds: number, tempoBpm: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.max(1, Math.round(durationSeconds / secondsPerStep(tempoBpm)));
}

export function playbackDurationSeconds(arrangementSteps: number, tempoBpm: number): number {
  return Math.max(0, arrangementSteps) * secondsPerStep(tempoBpm);
}

export function clampPlayhead(step: number, arrangementSteps: number): number {
  const end = Math.max(TOTAL_STEPS, arrangementSteps);
  if (!Number.isFinite(step)) return 0;
  return Math.max(0, Math.min(end, step));
}

export function transportAfterStep(
  playhead: number,
  arrangementSteps: number,
  looping: boolean,
): { playhead: number; ended: boolean; looped: boolean } {
  const end = Math.max(TOTAL_STEPS, arrangementSteps);
  if (playhead < end) return { playhead, ended: false, looped: false };
  if (looping) return { playhead: 0, ended: false, looped: true };
  return { playhead: end, ended: true, looped: false };
}

export function seekStepForBar(barIndex: number, arrangementBars: number): number {
  const bars = Math.max(MIN_ARRANGEMENT_BARS, arrangementBars);
  const index = Math.max(0, Math.min(bars - 1, Math.floor(barIndex)));
  return index * STEPS_PER_BAR;
}

export function defaultTracks(): StudioTrack[] {
  return [
    {
      id: "t1",
      name: "Lead",
      instrumentId: "grand-piano",
      kind: "midi",
      color: TRACK_COLORS[0],
      muted: false,
      solo: false,
      armed: true,
      volume: 0.9,
      clips: [{ id: "c1", startStep: 0, lengthSteps: 32, label: "MIDI clip", kind: "midi" }],
    },
    {
      id: "t2",
      name: "Bass",
      instrumentId: "finger-bass",
      kind: "midi",
      color: TRACK_COLORS[1],
      muted: false,
      solo: false,
      armed: false,
      volume: 0.74,
      clips: [{ id: "c2", startStep: 0, lengthSteps: 32, label: "MIDI clip", kind: "midi" }],
    },
    {
      id: "t3",
      name: "Drums",
      instrumentId: "drum-kit",
      kind: "midi",
      color: TRACK_COLORS[2],
      muted: false,
      solo: false,
      armed: false,
      volume: 0.9,
      clips: [{ id: "c3", startStep: 0, lengthSteps: 64, label: "Pattern", kind: "midi" }],
    },
    {
      id: "t4",
      name: "Vocal / Hum",
      instrumentId: "grand-piano",
      kind: "audio",
      color: TRACK_COLORS[3],
      muted: false,
      solo: false,
      armed: false,
      volume: 0.7,
      clips: [],
    },
  ];
}

export function trackAudible(track: StudioTrack, tracks: StudioTrack[]): boolean {
  const anySolo = tracks.some((item) => item.solo);
  return !track.muted && (!anySolo || track.solo);
}

export function inferTrackKind(track: Pick<StudioTrack, "id" | "name" | "kind">): TrackKind {
  if (track.kind === "audio" || track.kind === "midi") return track.kind;
  if (track.id === "t4" || /vocal|hum/i.test(track.name)) return "audio";
  return "midi";
}

export function isAudioTrack(track: Pick<StudioTrack, "id" | "name" | "kind">): boolean {
  return inferTrackKind(track) === "audio";
}

export function isMidiTrack(track: Pick<StudioTrack, "id" | "name" | "kind">): boolean {
  return inferTrackKind(track) === "midi";
}

export function normalizeTrack(track: StudioTrack): StudioTrack {
  return { ...track, kind: inferTrackKind(track) };
}

export function seedNotes(): MidiNote[] {
  return [
    { id: "n1", pitch: 60, startStep: 0, durationSteps: 4, velocity: 96 },
    { id: "n2", pitch: 64, startStep: 4, durationSteps: 4, velocity: 88 },
    { id: "n3", pitch: 67, startStep: 8, durationSteps: 4, velocity: 92 },
    { id: "n4", pitch: 72, startStep: 12, durationSteps: 8, velocity: 100 },
    { id: "n5", pitch: 67, startStep: 20, durationSteps: 4, velocity: 84 },
    { id: "n6", pitch: 64, startStep: 24, durationSteps: 4, velocity: 80 },
    { id: "n7", pitch: 60, startStep: 28, durationSteps: 4, velocity: 90 },
  ];
}
