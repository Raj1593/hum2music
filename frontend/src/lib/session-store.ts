import type { MidiNote, StudioTrack } from "@/lib/studio";
import {
  arrangementStepsForContent,
  clampTempo,
  defaultTracks,
  isAudioTrack,
  isMidiTrack,
  normalizeTrack,
  secondsPerStep,
  takeLengthSteps,
} from "@/lib/studio";
import type { ExtractedMidiNote, KeyEstimate, MelodyAnalysis, TuningOptions } from "@/lib/types";

export const SESSION_VERSION = 1;
export const PENDING_INSTRUMENT_KEY = "hum2music.pendingInstrument";
export const ACTIVE_PROJECT_KEY = "hum2music.activeProjectId";

export type TakeMeta = {
  id: string;
  sessionKey: string;
  trackId: string;
  name: string;
  source: "microphone" | "upload";
  mimeType: string;
  duration: number;
  sampleRate: number;
  startStep: number;
  createdAt: string;
};

export type MelodySessionState = {
  takeId: string | null;
  originalNotes: ExtractedMidiNote[];
  correctedNotes: ExtractedMidiNote[] | null;
  analysis: MelodyAnalysis | null;
  key: KeyEstimate | null;
  tuning: TuningOptions;
  applied: "original" | "corrected" | null;
};

export const DEFAULT_TUNING: TuningOptions = {
  reference_hz: 440,
  apply_pitch_correction: false,
  apply_scale_correction: false,
  correction_strength: 0,
  quantize: false,
  quantize_resolution: "sixteenth",
  tempo_bpm: 120,
  preserve_expression: true,
  key_label: null,
};

export type StudioSession = {
  version: number;
  projectId: string | null;
  tempoBpm: number;
  looping: boolean;
  masterVolume: number;
  selectedTrackId: string;
  tracks: StudioTrack[];
  notesByTrack: Record<string, MidiNote[]>;
  takes: TakeMeta[];
  melody?: MelodySessionState | null;
};

const DB_NAME = "hum2music-audio";
const TAKE_STORE = "takes";

export function sessionKey(projectId?: string | null): string {
  return projectId ? `hum2music.session.${projectId}` : "hum2music.session.untitled";
}

export const DEFAULT_TEMPO_BPM = 120;

export function resolveDefaultTempo(savedTempo?: number | null): number {
  if (typeof savedTempo !== "number" || !Number.isFinite(savedTempo)) return DEFAULT_TEMPO_BPM;
  return clampTempo(savedTempo);
}

export function emptySession(projectId: string | null, tempoBpm = DEFAULT_TEMPO_BPM): StudioSession {
  const tracks = defaultTracks();
  return {
    version: SESSION_VERSION,
    projectId,
    tempoBpm: resolveDefaultTempo(tempoBpm),
    looping: true,
    masterVolume: 0.86,
    selectedTrackId: tracks[0]?.id ?? "t1",
    tracks,
    notesByTrack: {},
    takes: [],
    melody: null,
  };
}

export function newProjectCreatePayload(
  input: { name: string; description?: string; tempo_bpm: number },
): {
  name: string;
  description?: string;
  tempo_bpm: number;
  tracks: { name: string; instrument_id: string }[];
  session: Record<string, unknown>;
} {
  const tempoBpm = resolveDefaultTempo(input.tempo_bpm);
  const session = emptySession(null, tempoBpm);
  return {
    name: input.name,
    description: input.description,
    tempo_bpm: tempoBpm,
    tracks: tracksForProjectSave(session),
    session: session as unknown as Record<string, unknown>,
  };
}

/** Explain why a stored session cannot be opened, or return null when it can. */
export function sessionProblem(raw: unknown): string | null {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const kept = "The saved data was left unchanged.";
  if (value.version !== SESSION_VERSION) {
    const found = typeof value.version === "number" || typeof value.version === "string" ? `version ${String(value.version).slice(0, 20)}` : "no version";
    return `This project uses an unsupported session format (${found}; this app supports version ${SESSION_VERSION}). ${kept} Update HUM2MUSIC and try again.`;
  }
  const notes = value.notesByTrack;
  if (
    !Array.isArray(value.tracks) ||
    value.tracks.some((track) => !track || typeof track !== "object") ||
    (notes !== undefined && (!notes || typeof notes !== "object" || Array.isArray(notes))) ||
    (value.takes !== undefined && !Array.isArray(value.takes))
  ) {
    return `This project's session data could not be read. ${kept}`;
  }
  return null;
}

/** Problem with this browser's stored copy, if one exists and cannot be opened. */
export function localSessionProblem(projectId?: string | null): string | null {
  if (typeof window === "undefined") return null;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(sessionKey(projectId));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StudioSession;
    const problem = sessionProblem(parsed);
    if (problem) return problem;
    normalizeSession(parsed);
    return null;
  } catch {
    return "The copy of this project in this browser could not be read. The saved data was left unchanged.";
  }
}

export function loadSession(projectId?: string | null): StudioSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(sessionKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudioSession;
    if (parsed.version !== SESSION_VERSION || !Array.isArray(parsed.tracks)) return null;
    return normalizeSession(parsed);
  } catch {
    return null;
  }
}

export function normalizeSession(session: StudioSession): StudioSession {
  const tracks = session.tracks.map((track) => normalizeTrack(track));
  const notesByTrack = { ...session.notesByTrack };
  for (const track of tracks) {
    if (isAudioTrack(track)) {
      delete notesByTrack[track.id];
    }
  }
  const audioTrack = tracks.find((track) => isAudioTrack(track));
  const takes = session.takes.map((take) => {
    const owner = tracks.find((track) => track.id === take.trackId);
    if (audioTrack && owner && isMidiTrack(owner)) {
      return { ...take, trackId: audioTrack.id };
    }
    return take;
  });
  const masterVolume =
    typeof session.masterVolume === "number" ? Math.max(0, Math.min(1, session.masterVolume)) : 0.86;
  const melody = session.melody
    ? {
        ...session.melody,
        tuning: { ...DEFAULT_TUNING, ...session.melody.tuning, tempo_bpm: session.tempoBpm },
      }
    : null;
  return { ...session, tracks, notesByTrack, takes, masterVolume, melody };
}

export function saveSession(session: StudioSession): boolean {
  if (typeof window === "undefined") return false;
  try {
    const normalized = normalizeSession(session);
    if (localSessionProblem(normalized.projectId)) return false;
    window.localStorage.setItem(sessionKey(normalized.projectId), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function sessionFromProject(projectId: string, raw: Record<string, unknown> | null | undefined, tempoBpm: number): StudioSession | null {
  if (!raw || !Array.isArray(raw.tracks)) return null;
  const parsed = raw as unknown as StudioSession;
  if (parsed.version !== SESSION_VERSION) return null;
  const tempo = typeof parsed.tempoBpm === "number" ? parsed.tempoBpm : tempoBpm;
  const base = emptySession(projectId, tempo);
  const notesByTrack =
    parsed.notesByTrack && typeof parsed.notesByTrack === "object" && !Array.isArray(parsed.notesByTrack)
      ? parsed.notesByTrack
      : {};
  return normalizeSession({
    ...base,
    ...parsed,
    projectId,
    tempoBpm: tempo,
    tracks: parsed.tracks,
    notesByTrack,
    takes: Array.isArray(parsed.takes) ? parsed.takes : [],
  });
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortValue((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

// Every field is part of the fingerprint unless it is excluded here, so new
// session and track fields are covered automatically.
const SESSION_EXCLUDED = ["version", "projectId"] as const;
// Stored clips are display placeholders; the timeline derives them from notes and takes.
const TRACK_EXCLUDED = ["clips"] as const;

function fingerprintFields<T extends object>(value: T, excluded: readonly (keyof T)[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !excluded.includes(key as keyof T)));
}

export function sessionFingerprint(session: StudioSession): string {
  const normalized = normalizeSession(session);
  return stableStringify({
    ...fingerprintFields(normalized, SESSION_EXCLUDED),
    tracks: normalized.tracks.map((track) => ({
      ...fingerprintFields(track, TRACK_EXCLUDED),
      // Omitted when empty so fingerprints of existing sessions stay the same.
      performance: track.performance || undefined,
    })),
    melody: normalized.melody ?? null,
  });
}

export function tracksForProjectSave(session: StudioSession): { name: string; instrument_id: string }[] {
  return session.tracks.map((track) => ({
    name: track.name,
    instrument_id: track.instrumentId,
  }));
}

// crypto.randomUUID is unavailable on plain-HTTP LAN addresses.
export function newUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The server version that this browser's local copy is based on. */
export type SyncState = { updatedAt: string; fingerprint: string };

export function readSyncState(projectId: string): SyncState | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(`hum2music.sync.${projectId}`) ?? "null") as SyncState | null;
    return parsed && typeof parsed.updatedAt === "string" && typeof parsed.fingerprint === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSyncState(projectId: string, updatedAt: string, session: StudioSession | null): void {
  try {
    const state: SyncState = { updatedAt, fingerprint: session ? sessionFingerprint(session) : "" };
    window.localStorage.setItem(`hum2music.sync.${projectId}`, JSON.stringify(state));
  } catch {
    // Without a marker the local copy is treated as unsaved work.
  }
}

export function readActiveProjectId(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(ACTIVE_PROJECT_KEY);
}

export function writeActiveProjectId(projectId?: string | null): void {
  if (typeof window === "undefined") return;
  if (projectId) {
    window.localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
    return;
  }
  window.localStorage.removeItem(ACTIVE_PROJECT_KEY);
}

export function loadActiveSession(): StudioSession {
  const projectId = readActiveProjectId();
  return loadSession(projectId) ?? emptySession(projectId);
}

export function leadMidiTrack(session: StudioSession): StudioTrack | undefined {
  const tracks = session.tracks.map((track) => normalizeTrack(track));
  return tracks.find((track) => track.name === "Lead" && isMidiTrack(track)) ?? tracks.find((track) => isMidiTrack(track));
}

export function extractedNotesToMidi(notes: ExtractedMidiNote[], tempoBpm: number): MidiNote[] {
  const stepSeconds = secondsPerStep(tempoBpm);
  return notes.map((note, index) => {
    const startStep = Math.max(0, Math.round(note.start / stepSeconds));
    const durationSteps = Math.max(1, Math.round(note.duration / stepSeconds));
    return {
      id: `ext-${Date.now()}-${index}-${note.note}`,
      pitch: Math.max(0, Math.min(127, Math.round(note.note))),
      startStep,
      durationSteps,
      velocity: Math.max(1, Math.min(127, Math.round(note.velocity))),
      confidence: note.confidence,
      uncertain: Boolean(note.uncertain),
    };
  });
}

export function contentEndStep(session: Pick<StudioSession, "notesByTrack" | "takes" | "tempoBpm">): number {
  let end = 0;
  for (const notes of Object.values(session.notesByTrack ?? {})) {
    for (const note of notes ?? []) {
      if (!note || !Number.isFinite(note.startStep) || !Number.isFinite(note.durationSteps)) continue;
      end = Math.max(end, note.startStep + Math.max(0, note.durationSteps));
    }
  }
  for (const take of session.takes ?? []) {
    if (!take) continue;
    end = Math.max(end, Math.max(0, take.startStep) + takeLengthSteps(take.duration, session.tempoBpm));
  }
  return end;
}

export function arrangementStepsForSession(
  session: Pick<StudioSession, "notesByTrack" | "takes" | "tempoBpm">,
): number {
  return arrangementStepsForContent(contentEndStep(session));
}

export function applyExtractedMelody(
  session: StudioSession,
  notes: MidiNote[],
): StudioSession {
  const lead = leadMidiTrack(session);
  if (!lead) return session;
  const tracks = session.tracks.map((track) => normalizeTrack(track));
  const notesByTrack = { ...session.notesByTrack };
  for (const track of tracks) {
    if (isAudioTrack(track)) delete notesByTrack[track.id];
  }
  notesByTrack[lead.id] = notes;
  return {
    ...session,
    tracks,
    notesByTrack,
    selectedTrackId: lead.id,
  };
}

export function recordingDestination(session: StudioSession): StudioTrack | undefined {
  const tracks = session.tracks.map((track) => normalizeTrack(track));
  return (
    tracks.find((track) => track.armed && isAudioTrack(track)) ??
    tracks.find((track) => isAudioTrack(track)) ??
    tracks.find((track) => track.armed) ??
    tracks.find((track) => track.id === session.selectedTrackId)
  );
}

export type CapturedTakeInput = {
  name: string;
  source: "microphone" | "upload";
  blob: Blob;
  duration: number;
  sampleRate: number;
};

export async function attachTakeToSession(
  session: StudioSession,
  captured: CapturedTakeInput,
  startStep: number,
): Promise<StudioSession> {
  const destination = recordingDestination(session);
  if (!destination) return session;
  const id = `take-${newUuid()}`;
  await saveTakeBlob(id, captured.blob);
  const take: TakeMeta = {
    id,
    sessionKey: session.projectId ?? "untitled",
    trackId: destination.id,
    name: captured.name,
    source: captured.source,
    mimeType: captured.blob.type || "audio/webm",
    duration: captured.duration,
    sampleRate: captured.sampleRate,
    startStep: Math.max(0, Math.floor(startStep)),
    createdAt: new Date().toISOString(),
  };
  return { ...session, takes: [take, ...session.takes] };
}

export async function deleteTakeFromSession(session: StudioSession, takeId: string, keepAudio = false): Promise<StudioSession> {
  try {
    if (!keepAudio) await deleteTakeBlob(takeId);
  } catch {
    // Metadata is still removed so a missing blob cannot resurrect the take after refresh.
  }
  return { ...session, takes: session.takes.filter((take) => take.id !== takeId) };
}

export function readPendingInstrument(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(PENDING_INSTRUMENT_KEY);
}

export function writePendingInstrument(instrumentId: string): void {
  window.localStorage.setItem(PENDING_INSTRUMENT_KEY, instrumentId);
}

export function clearPendingInstrument(): void {
  window.localStorage.removeItem(PENDING_INSTRUMENT_KEY);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TAKE_STORE)) {
        db.createObjectStore(TAKE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveTakeBlob(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TAKE_STORE, "readwrite");
    tx.objectStore(TAKE_STORE).put(blob, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadTakeBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  const blob = await new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(TAKE_STORE, "readonly");
    const request = tx.objectStore(TAKE_STORE).get(id);
    request.onsuccess = () => resolve((request.result as Blob | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return blob;
}

export async function deleteTakeBlob(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TAKE_STORE, "readwrite");
    tx.objectStore(TAKE_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
