export const BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID ?? "development";

const RELOADED_FOR_KEY = "hum2music.reloadedForBuild";
const RECOVERY_KEY = "hum2music.recoverAfterUpdate";

export async function fetchLatestBuildId(): Promise<string | null> {
  try {
    const response = await fetch(`/build-id?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as { buildId?: unknown };
    return typeof body.buildId === "string" && body.buildId ? body.buildId : null;
  } catch {
    return null;
  }
}

/** Automatic reloads happen at most once per target build, so a mixed rollout cannot loop. */
export function canAutoReload(target: string): boolean {
  try {
    return window.sessionStorage.getItem(RELOADED_FOR_KEY) !== target;
  } catch {
    return false;
  }
}

export function reloadIntoBuild(target: string, recovering: boolean): void {
  try {
    window.sessionStorage.setItem(RELOADED_FOR_KEY, target);
    if (recovering) window.sessionStorage.setItem(RECOVERY_KEY, "1");
  } catch {
    // Recovery itself relies on the local session copy.
  }
  window.location.reload();
}

export function consumeRecoveryNotice(): boolean {
  try {
    const pending = window.sessionStorage.getItem(RECOVERY_KEY) === "1";
    window.sessionStorage.removeItem(RECOVERY_KEY);
    return pending;
  } catch {
    return false;
  }
}
