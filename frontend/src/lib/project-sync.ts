import { ApiError, api } from "@/lib/api";
import {
  emptySession,
  loadSession,
  localSessionProblem,
  sessionProblem,
  loadTakeBlob,
  normalizeSession,
  readSyncState,
  saveSession,
  saveTakeBlob,
  sessionFingerprint,
  sessionFromProject,
  tracksForProjectSave,
  writeSyncState,
  type StudioSession,
  type TakeMeta,
} from "@/lib/session-store";
import type { Project } from "@/lib/types";

export const CONFLICT_MESSAGE =
  "This project was saved more recently elsewhere. Reload it or use Save As to avoid overwriting.";

/** Base version for a local copy of unknown origin; it never matches a server timestamp. */
export const UNKNOWN_BASE = "1970-01-01T00:00:00Z";

/** Called when a project cannot be loaded. Returns the base version for any edits made meanwhile. */
export function offlineBase(projectId: string): string | null {
  const sync = readSyncState(projectId);
  if (loadSession(projectId)) return sync?.updatedAt ?? null;
  // There is no local copy, so anything edited now is not based on a server version.
  writeSyncState(projectId, UNKNOWN_BASE, null);
  return UNKNOWN_BASE;
}

export type ResolvedSession = {
  session: StudioSession;
  status: "saved" | "unsaved" | "conflict";
  baseUpdatedAt: string;
};

async function cachedBlob(takeId: string): Promise<Blob | null> {
  try {
    return await loadTakeBlob(takeId);
  } catch {
    return null;
  }
}

async function cacheBlob(takeId: string, blob: Blob): Promise<void> {
  try {
    await saveTakeBlob(takeId, blob);
  } catch {
    // The cache is optional once the audio is on the server.
  }
}

export class UnreadableSessionError extends ApiError {
  constructor(message: string) {
    super(message, 409);
  }
}

/** Why this project must not be opened. Only a project with no stored session may start blank. */
export function unreadableSession(projectId: string | null, remote?: Project | null): string | null {
  if (remote && remote.session !== null && remote.session !== undefined) {
    const problem = sessionProblem(remote.session);
    if (problem) return problem;
    try {
      if (!sessionFromProject(remote.id, remote.session, remote.tempo_bpm)) throw new Error("unreadable");
    } catch {
      return "This project's session data could not be read. The saved data was left unchanged.";
    }
  }
  return localSessionProblem(projectId);
}

export function assertReadableSession(projectId: string | null, remote?: Project | null): void {
  const problem = unreadableSession(projectId, remote);
  if (problem) throw new UnreadableSessionError(problem);
}

/** Decide between this browser's copy and the server copy without discarding unsaved work. */
export function resolveSession(remote: Project): ResolvedSession {
  assertReadableSession(remote.id, remote);
  const backend = sessionFromProject(remote.id, remote.session ?? null, remote.tempo_bpm);
  const stored = loadSession(remote.id);
  const local = stored ? { ...stored, projectId: remote.id } : null;
  const sync = readSyncState(remote.id);
  const base = remote.updated_at;

  const acceptRemote = (session: StudioSession): ResolvedSession => {
    writeSyncState(remote.id, base, session);
    return { session, status: "saved", baseUpdatedAt: base };
  };

  if (!backend) {
    // A missing server session is not the same as a saved empty session.
    const session = local ? { ...local, tempoBpm: local.tempoBpm || remote.tempo_bpm } : emptySession(remote.id, remote.tempo_bpm);
    // An empty fingerprint marks this copy as unsaved work based on the current version.
    writeSyncState(remote.id, base, null);
    return { session, status: "unsaved", baseUpdatedAt: base };
  }
  if (!local) return acceptRemote(backend);

  const localPrint = sessionFingerprint(local);
  if (localPrint === sessionFingerprint(backend)) return acceptRemote(backend);
  // Without a known base version the local copy may be stale, so never autosave it over the server.
  if (!sync) {
    writeSyncState(remote.id, UNKNOWN_BASE, null);
    return { session: local, status: "conflict", baseUpdatedAt: UNKNOWN_BASE };
  }
  if (localPrint === sync.fingerprint) return acceptRemote(backend);
  if (sync.updatedAt === base) return { session: local, status: "unsaved", baseUpdatedAt: base };
  return { session: local, status: "conflict", baseUpdatedAt: sync.updatedAt };
}

const pendingDownloads = new Map<string, Promise<Blob | null>>();

/** Read take audio from the IndexedDB cache, falling back to the server. */
export async function loadTakeAudio(projectId: string | null | undefined, take: TakeMeta): Promise<Blob | null> {
  const cached = await cachedBlob(take.id);
  if (cached || !projectId) return cached;
  const key = `${projectId}/${take.id}`;
  let pending = pendingDownloads.get(key);
  if (!pending) {
    pending = api
      .downloadTake(projectId, take.id)
      .then(async (blob) => {
        if (!blob) return null;
        // Session metadata is untrusted; only media types may back a same-origin blob URL.
        const mediaType = typeof take.mimeType === "string" && /^(audio|video)\//i.test(take.mimeType) ? take.mimeType : blob.type;
        const typed = blob.type !== mediaType ? new Blob([blob], { type: mediaType }) : blob;
        await cacheBlob(take.id, typed);
        return typed;
      })
      .finally(() => pendingDownloads.delete(key));
    pendingDownloads.set(key, pending);
  }
  return pending;
}

/** Upload audio the server lacks. Returns the IDs of takes known to be stored there. */
export async function uploadMissingTakes(projectId: string, takes: TakeMeta[]): Promise<string[]> {
  if (takes.length === 0) return [];
  const stored = new Set((await api.listTakes(projectId)).map((take) => take.take_id));
  const available: string[] = [];
  for (const take of takes) {
    if (!stored.has(take.id)) {
      const blob = await cachedBlob(take.id);
      if (!blob) continue;
      try {
        await api.uploadTake(projectId, take, blob);
      } catch (error) {
        if (error instanceof ApiError) {
          throw new ApiError(`Could not upload "${take.name}": ${error.message}`, error.status === 409 ? 422 : error.status);
        }
        throw error;
      }
    }
    available.push(take.id);
  }
  return available;
}

export async function saveProjectSession(
  projectId: string,
  session: StudioSession,
  options: { name?: string; expectedUpdatedAt?: string | null; recordSync?: boolean },
): Promise<Project> {
  if (session.takes.length > 0 && options.expectedUpdatedAt) {
    // Detect a conflict before uploading, so a stale save leaves no audio behind.
    const remote = await api.getProject(projectId);
    if (remote.updated_at !== options.expectedUpdatedAt && (remote.session || options.expectedUpdatedAt !== UNKNOWN_BASE)) {
      const stored = sessionFromProject(projectId, remote.session ?? null, remote.tempo_bpm);
      if (!stored || sessionFingerprint(stored) !== sessionFingerprint(session)) throw new ApiError(CONFLICT_MESSAGE, 409);
    }
  }
  const required = await uploadMissingTakes(projectId, session.takes);
  const send = (expected: string | null | undefined) =>
    api.saveProject(projectId, {
      name: options.name,
      tempo_bpm: session.tempoBpm,
      tracks: tracksForProjectSave(session),
      session: { ...session, projectId } as unknown as Record<string, unknown>,
      expected_updated_at: expected ?? undefined,
      required_take_ids: required,
      prune_takes: true,
    });
  let saved: Project;
  try {
    saved = await send(options.expectedUpdatedAt);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    const remote = await api.getProject(projectId).catch(() => null);
    if (!remote) throw error;
    const stored = sessionFromProject(projectId, remote.session ?? null, remote.tempo_bpm);
    if (stored && sessionFingerprint(stored) === sessionFingerprint(session)) {
      // An earlier attempt, or another page in this browser, already stored this content.
      saved = remote;
    } else if (!remote.session && options.expectedUpdatedAt === UNKNOWN_BASE) {
      saved = await send(remote.updated_at);
    } else {
      throw error;
    }
  }
  if (options.recordSync !== false) writeSyncState(projectId, saved.updated_at, session);
  return saved;
}

/** Create a new project with all of its audio in a single server transaction. */
export async function saveSessionAsNewProject(
  session: StudioSession,
  options: { name: string; sourceProjectId: string | null; requestId: string; retry?: boolean },
): Promise<{ project: Project; session: StudioSession }> {
  const normalized = normalizeSession(session);
  const { sourceProjectId } = options;
  const completed = options.retry ? await api.findSaveAsResult(options.requestId) : null;
  const stored = new Set(
    !completed && sourceProjectId && normalized.takes.length > 0
      ? (await api.listTakes(sourceProjectId)).map((t) => t.take_id)
      : [],
  );
  const files = new Map<string, Blob>();
  const blobs: (Blob | null)[] = [];
  for (const take of normalized.takes) {
    const blob = await cachedBlob(take.id);
    blobs.push(blob);
    if (completed || stored.has(take.id)) continue;
    if (!blob) {
      throw new Error(
        `Cannot copy recording "${take.name}" because its audio is missing. Open the project once in the browser that recorded it, or delete that recording.`,
      );
    }
    files.set(take.id, blob);
  }

  const project = completed ?? (await api.saveAsProject({
    name: options.name,
    tempo_bpm: normalized.tempoBpm,
    tracks: tracksForProjectSave(normalized),
    session: normalized as unknown as Record<string, unknown>,
    source_project_id: sourceProjectId,
    request_id: options.requestId,
  }, files));
  const created = sessionFromProject(project.id, project.session ?? null, project.tempo_bpm);
  if (!created) throw new Error("The server returned an unreadable project.");

  await Promise.all(
    created.takes.map((take, index) => {
      const blob = blobs[index];
      return blob && normalized.takes[index]?.createdAt === take.createdAt ? cacheBlob(take.id, blob) : Promise.resolve();
    }),
  );
  // A replayed request may return a project that has since been edited in this browser.
  if (!loadSession(project.id)) {
    saveSession(created);
    writeSyncState(project.id, project.updated_at, created);
  }
  return { project, session: created };
}
