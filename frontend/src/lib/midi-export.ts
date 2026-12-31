import type { StudioSession } from "@/lib/session-store";
import {
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  STEPS_PER_BEAT,
  isAudioTrack,
  isMidiTrack,
  type MidiNote,
  type StudioTrack,
} from "@/lib/studio";

/** 480 ticks per quarter note. One HUM2MUSIC step is a sixteenth, so 120 ticks. */
export const MIDI_PPQ = 480;
export const MIDI_TICKS_PER_STEP = MIDI_PPQ / STEPS_PER_BEAT;
export const MIDI_MIME_TYPE = "audio/midi";
/** Standard MIDI variable-length quantities are at most four bytes. */
export const MIDI_VLQ_MAX = 0x0fffffff;
const MIDI_TRACK_NAME_MAX_BYTES = 127;

type MidiEvent = {
  tick: number;
  order: number;
  bytes: number[];
};

export class MidiExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MidiExportError";
  }
}

export function stepsToMidiTicks(steps: number): number {
  if (!Number.isFinite(steps) || steps < 0) {
    throw new MidiExportError("MIDI timing must be a finite, non-negative step position.");
  }
  return Math.round(steps * MIDI_TICKS_PER_STEP);
}

export function encodeMidiVlq(value: number): number[] {
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new MidiExportError("MIDI delta times must be non-negative integers.");
  }
  if (value > MIDI_VLQ_MAX) {
    throw new MidiExportError("MIDI delta times must not exceed 0x0FFFFFFF.");
  }
  let current = value;
  const bytes = [current & 0x7f];
  current >>= 7;
  while (current > 0) {
    bytes.unshift((current & 0x7f) | 0x80);
    current >>= 7;
  }
  return bytes;
}

export function exportSessionMidi(session: StudioSession): Uint8Array {
  validateTempo(session.tempoBpm);
  const midiTracks = session.tracks.filter((track) => isMidiTrack(track) && !isAudioTrack(track));
  const chunks = [
    headerChunk(1 + midiTracks.length),
    conductorTrack(session.tempoBpm),
    ...midiTracks.map((track, index) => arrangementTrack(track, session.notesByTrack[track.id] ?? [], index)),
  ];
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

export function midiBlob(session: StudioSession): Blob {
  const bytes = exportSessionMidi(session);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: MIDI_MIME_TYPE });
}

function validateTempo(tempoBpm: number): void {
  if (!Number.isFinite(tempoBpm) || tempoBpm < MIN_TEMPO_BPM || tempoBpm > MAX_TEMPO_BPM) {
    throw new MidiExportError(`Tempo must be between ${MIN_TEMPO_BPM} and ${MAX_TEMPO_BPM} BPM.`);
  }
}

function validateNote(note: MidiNote, trackName: string): void {
  if (!note || typeof note !== "object") {
    throw new MidiExportError(`Track "${trackName}" contains an unreadable MIDI note.`);
  }
  if (!Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127) {
    throw new MidiExportError(`Track "${trackName}" has an invalid pitch. MIDI pitch must be an integer from 0 to 127.`);
  }
  if (!Number.isInteger(note.velocity) || note.velocity < 1 || note.velocity > 127) {
    throw new MidiExportError(`Track "${trackName}" has an invalid velocity. MIDI velocity must be an integer from 1 to 127.`);
  }
  if (!Number.isFinite(note.startStep) || note.startStep < 0) {
    throw new MidiExportError(`Track "${trackName}" has an invalid start position.`);
  }
  if (!Number.isFinite(note.durationSteps) || note.durationSteps <= 0) {
    throw new MidiExportError(`Track "${trackName}" has an invalid note duration.`);
  }
}

function headerChunk(trackCount: number): Uint8Array {
  const chunk = new Uint8Array(14);
  writeAscii(chunk, 0, "MThd");
  writeUint32(chunk, 4, 6);
  writeUint16(chunk, 8, 1);
  writeUint16(chunk, 10, trackCount);
  writeUint16(chunk, 12, MIDI_PPQ);
  return chunk;
}

function conductorTrack(tempoBpm: number): Uint8Array {
  const micros = Math.round(60_000_000 / tempoBpm);
  return trackChunk([
    { tick: 0, order: 0, bytes: metaText(0x03, "HUM2MUSIC") },
    { tick: 0, order: 1, bytes: [0xff, 0x51, 0x03, (micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff] },
    { tick: 0, order: 2, bytes: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] },
  ]);
}

function arrangementTrack(track: StudioTrack, notes: MidiNote[], index: number): Uint8Array {
  const channel = index % 16;
  const events: MidiEvent[] = [{ tick: 0, order: 0, bytes: metaText(0x03, track.name || `Track ${index + 1}`) }];
  for (const note of notes) {
    validateNote(note, track.name);
    const start = stepsToMidiTicks(note.startStep);
    const end = stepsToMidiTicks(note.startStep + note.durationSteps);
    if (end <= start) {
      throw new MidiExportError(`Track "${track.name}" has a note duration that is too short to export.`);
    }
    events.push({ tick: start, order: 2, bytes: [0x90 | channel, note.pitch, note.velocity] });
    events.push({ tick: end, order: 1, bytes: [0x80 | channel, note.pitch, 0] });
  }
  return trackChunk(events);
}

function trackChunk(events: MidiEvent[]): Uint8Array {
  const sorted = [...events].sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let lastTick = 0;
  for (const event of sorted) {
    body.push(...encodeMidiVlq(event.tick - lastTick), ...event.bytes);
    lastTick = event.tick;
  }
  body.push(0x00, 0xff, 0x2f, 0x00);
  const chunk = new Uint8Array(8 + body.length);
  writeAscii(chunk, 0, "MTrk");
  writeUint32(chunk, 4, body.length);
  chunk.set(body, 8);
  return chunk;
}

function toMidiAsciiBytes(text: string): number[] {
  const bytes: number[] = [];
  for (const char of text) {
    if (bytes.length >= MIDI_TRACK_NAME_MAX_BYTES) break;
    const code = char.codePointAt(0) ?? 0x3f;
    bytes.push(code >= 0x20 && code <= 0x7e ? code : 0x3f);
  }
  return bytes;
}

function metaText(type: number, text: string): number[] {
  const bytes = toMidiAsciiBytes(text);
  return [0xff, type, bytes.length, ...bytes];
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) target[offset + i] = text.charCodeAt(i);
}

function writeUint16(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >> 8) & 0xff;
  target[offset + 1] = value & 0xff;
}

function writeUint32(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >> 24) & 0xff;
  target[offset + 1] = (value >> 16) & 0xff;
  target[offset + 2] = (value >> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}
