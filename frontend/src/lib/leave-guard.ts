let unsaved = false;
let preserveWork: (() => boolean) | null = null;
const busy = new Set<string>();

export function setLeaveGuard(active: boolean): void {
  unsaved = active;
}

export function hasUnsavedLeaveGuard(): boolean {
  return unsaved;
}

/** Mark transient activity, such as recording, that an automatic reload must not interrupt. */
export function setReloadBlocker(key: string, active: boolean): void {
  if (active) busy.add(key);
  else busy.delete(key);
}

export function isReloadBlocked(key?: string): boolean {
  return key ? busy.has(key) : busy.size > 0;
}

/** Register a callback that stores unsaved work locally and reports whether it is safe to reload. */
export function setWorkPreserver(preserver: (() => boolean) | null): void {
  preserveWork = preserver;
}

export function preserveWorkForReload(): boolean {
  return preserveWork ? preserveWork() : !unsaved;
}

export const LEAVE_WARNING = "You have unsaved changes that may not be recoverable. Leave this page anyway?";
