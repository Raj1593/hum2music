import {
  loadSession,
  newUuid,
  normalizeSession,
  readSyncState,
  saveSession,
  sessionFingerprint,
  sessionKey,
  SESSION_VERSION,
  writeSyncState,
  type StudioSession,
} from "@/lib/session-store";

/** Edits from one tab that diverged from the shared local copy. */
export type TabDraft = {
  id: string;
  session: StudioSession;
  baseUpdatedAt: string | null;
  savedAt: number;
  /** Fingerprint of the shared copy if this same tab wrote it. */
  ownShared?: string | null;
};

function scope(projectId: string | null | undefined): string {
  return projectId || "untitled";
}

function draftPrefix(projectId: string | null | undefined): string {
  return `hum2music.draft.${scope(projectId)}.`;
}

function ownerKey(projectId: string | null | undefined): string {
  return `hum2music.myDraft.${scope(projectId)}`;
}

function parseDraft(raw: string | null): TabDraft | null {
  try {
    const draft = JSON.parse(raw ?? "null") as TabDraft | null;
    if (!draft || draft.session?.version !== SESSION_VERSION || !Array.isArray(draft.session.tracks)) return null;
    return { ...draft, session: normalizeSession(draft.session) };
  } catch {
    return null;
  }
}

export function listDrafts(projectId: string | null | undefined): TabDraft[] {
  const drafts: TabDraft[] = [];
  try {
    const prefix = draftPrefix(projectId);
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const draft = parseDraft(window.localStorage.getItem(key));
      if (draft) drafts.push(draft);
    }
  } catch {
    // Storage is unavailable.
  }
  return drafts.sort((a, b) => b.savedAt - a.savedAt);
}

export function removeDraft(projectId: string | null | undefined, id: string): void {
  try {
    window.localStorage.removeItem(draftPrefix(projectId) + id);
    if (window.sessionStorage.getItem(ownerKey(projectId)) === id) window.sessionStorage.removeItem(ownerKey(projectId));
  } catch {
    // Storage is unavailable.
  }
}

/** True when a diverged draft or the shared copy still needs this recording. */
export function isTakeReferencedElsewhere(projectId: string | null | undefined, takeId: string, includeShared: boolean): boolean {
  const copies = listDrafts(projectId).map((draft) => draft.session);
  const shared = includeShared ? loadSession(projectId) : null;
  if (shared) copies.push(shared);
  return copies.some((copy) => copy.takes.some((take) => take.id === takeId));
}

function printOf(session: StudioSession | null): string | null {
  return session ? sessionFingerprint(session) : null;
}

/**
 * One tab's view of the shared local copy. Once another tab has changed that
 * copy, this tab writes to its own draft so neither side is overwritten.
 */
export class TabCopy {
  private seen: string | null;
  private draftId: string | null = null;
  private base: string | null = null;
  private ownShared: string | null = null;

  constructor(readonly projectId: string | null) {
    this.seen = printOf(loadSession(projectId));
  }

  /** True when the shared copy holds nothing written by another tab. */
  ownsShared(): boolean {
    if (!this.draftId) return !this.sharedChanged();
    return this.ownShared !== null && printOf(loadSession(this.projectId)) === this.ownShared;
  }

  get detached(): boolean {
    return this.draftId !== null;
  }

  get storageKeys(): string[] {
    return [sessionKey(this.projectId), `hum2music.sync.${this.projectId}`];
  }

  setBase(base: string | null): void {
    this.base = base;
  }

  /** Accept whatever is in the shared copy now as this tab's starting point. */
  resync(): void {
    this.seen = printOf(loadSession(this.projectId));
  }

  sharedChanged(): boolean {
    return printOf(loadSession(this.projectId)) !== this.seen;
  }

  /** True when the shared copy is exactly the version last synced with the server. */
  sharedIsSaved(): boolean {
    if (!this.projectId) return false;
    const shared = printOf(loadSession(this.projectId));
    return shared !== null && readSyncState(this.projectId)?.fingerprint === shared;
  }

  /** Reclaim the draft this tab held before a reload. */
  reclaim(): TabDraft | null {
    try {
      const id = window.sessionStorage.getItem(ownerKey(this.projectId));
      if (!id) return null;
      const draft = parseDraft(window.localStorage.getItem(draftPrefix(this.projectId) + id));
      return draft ? this.adopt(draft) : null;
    } catch {
      return null;
    }
  }

  /** Take over a draft under a fresh ID, so a duplicated tab cannot share it. */
  adopt(draft: TabDraft): TabDraft {
    this.draftId = null;
    this.base = draft.baseUpdatedAt;
    this.detach();
    this.ownShared = draft.ownShared ?? null;
    if (this.writeDraft(draft.session)) removeDraft(this.projectId, draft.id);
    else this.draftId = draft.id;
    return draft;
  }

  otherDrafts(): TabDraft[] {
    return listDrafts(this.projectId).filter((draft) => draft.id !== this.draftId);
  }

  detach(keepShared = false): void {
    if (this.draftId) return;
    this.ownShared = keepShared ? this.seen : null;
    this.draftId = newUuid();
    try {
      window.sessionStorage.setItem(ownerKey(this.projectId), this.draftId);
    } catch {
      // The draft is still offered for recovery after a reload.
    }
  }

  release(): void {
    if (this.draftId) removeDraft(this.projectId, this.draftId);
    this.draftId = null;
  }

  private writeDraft(session: StudioSession): boolean {
    if (!this.draftId) return false;
    try {
      const draft: TabDraft = { id: this.draftId, session, baseUpdatedAt: this.base, savedAt: Date.now(), ownShared: this.ownShared };
      window.localStorage.setItem(draftPrefix(this.projectId) + this.draftId, JSON.stringify(draft));
      return true;
    } catch {
      return false;
    }
  }

  write(session: StudioSession): boolean {
    if (!this.draftId && this.sharedChanged()) {
      if (printOf(loadSession(this.projectId)) === sessionFingerprint(session)) {
        this.resync();
        return true;
      }
      this.detach();
    }
    if (this.draftId) return this.writeDraft(session);
    const ok = saveSession(session);
    if (ok) this.seen = sessionFingerprint(session);
    return ok;
  }

  /** Record a completed save without disturbing a copy another tab has taken over. */
  recordSave(updatedAt: string, saved: StudioSession, current: StudioSession): void {
    if (!this.projectId) return;
    this.base = updatedAt;
    if (this.draftId || this.sharedChanged()) {
      if (sessionFingerprint(saved) === sessionFingerprint(current)) this.release();
      else this.write(current);
      return;
    }
    writeSyncState(this.projectId, updatedAt, saved);
  }
}
