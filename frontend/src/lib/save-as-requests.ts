import { newUuid, sessionFingerprint, type StudioSession } from "@/lib/session-store";

/** A Save As request whose outcome this browser has not confirmed. */
export type PendingSaveAs = {
  id: string;
  name: string;
  tempoBpm: number;
  hash: string;
  createdAt: number;
  dismissed?: boolean;
};

const MAX_PENDING = 5;
const memory = new Map<string, PendingSaveAs[]>();

function storageKey(sourceId: string | null | undefined): string {
  return `hum2music.saveAs.${sourceId || "untitled"}`;
}

// Compact 53-bit hash (cyrb53) with the length appended; the server also verifies the full content.
function hash(value: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}-${value.length}`;
}

export function listPendingSaveAs(sourceId: string | null | undefined): PendingSaveAs[] {
  const key = storageKey(sourceId);
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "[]") as PendingSaveAs[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return memory.get(key) ?? [];
  }
}

function store(sourceId: string | null | undefined, pending: PendingSaveAs[]): void {
  const key = storageKey(sourceId);
  memory.set(key, pending);
  try {
    if (pending.length) window.localStorage.setItem(key, JSON.stringify(pending));
    else window.localStorage.removeItem(key);
  } catch {
    // Falls back to memory for the lifetime of this page.
  }
}

/** Return the idempotency key for this exact request, persisting it before anything is sent. */
export function beginSaveAs(
  sourceId: string | null | undefined,
  name: string,
  session: StudioSession,
): { request: PendingSaveAs; retry: boolean } {
  const digest = hash(`${name}\n${sessionFingerprint(session)}`);
  const pending = listPendingSaveAs(sourceId);
  const existing = pending.find((item) => item.hash === digest && item.name === name);
  if (existing) return { request: existing, retry: true };
  const request = { id: newUuid(), name, tempoBpm: session.tempoBpm, hash: digest, createdAt: Date.now() };
  store(sourceId, [request, ...pending].slice(0, MAX_PENDING));
  return { request, retry: false };
}

/** Hide the notice but keep the key, so an identical retry still reuses the project. */
export function dismissSaveAs(sourceId: string | null | undefined, id: string): void {
  store(
    sourceId,
    listPendingSaveAs(sourceId).map((item) => (item.id === id ? { ...item, dismissed: true } : item)),
  );
}

export function finishSaveAs(sourceId: string | null | undefined, id: string): void {
  store(
    sourceId,
    listPendingSaveAs(sourceId).filter((item) => item.id !== id),
  );
}
