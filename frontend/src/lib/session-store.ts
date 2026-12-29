import type { MidiNote, StudioTrack } from "@/lib/studio";
import { defaultTracks, isAudioTrack, isMidiTrack, normalizeTrack, seedNotes } from "@/lib/studio";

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

export type StudioSession = {
  version: number;
  projectId: string | null;
  tempoBpm: number;
  looping: boolean;
  selectedTrackId: string;
  tracks: StudioTrack[];
  notesByTrack: Record<string, MidiNote[]>;
  takes: TakeMeta[];
};

const DB_NAME = "hum2music-audio";
const TAKE_STORE = "takes";

export function sessionKey(projectId?: string | null): string {
  return projectId ? `hum2music.session.${projectId}` : "hum2music.session.untitled";
}

export function emptySession(projectId: string | null, tempoBpm = 120): StudioSession {
  const tracks = defaultTracks();
  return {
    version: SESSION_VERSION,
    projectId,
    tempoBpm,
    looping: true,
    selectedTrackId: tracks[0]?.id ?? "t1",
    tracks,
    notesByTrack: { [tracks[0].id]: seedNotes() },
    takes: [],
  };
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
  return { ...session, tracks, notesByTrack, takes };
}

export function saveSession(session: StudioSession): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeSession(session);
  window.localStorage.setItem(sessionKey(normalized.projectId), JSON.stringify(normalized));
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
  const id = `take-${Date.now()}`;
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
