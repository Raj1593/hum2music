"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode, useEffect, useState } from "react";
import { BUILD_ID, canAutoReload, fetchLatestBuildId, reloadIntoBuild } from "@/lib/build-version";
import { cn } from "@/lib/cn";
import { hasUnsavedLeaveGuard, isReloadBlocked, LEAVE_WARNING, preserveWorkForReload } from "@/lib/leave-guard";
import { readActiveProjectId } from "@/lib/session-store";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/studio", label: "Music Studio" },
  { href: "/record", label: "Record" },
  { href: "/library", label: "Instrument Library" },
  { href: "/settings", label: "Audio Settings" },
];

const BUILD_CHECK_MS = 30_000;

function isUserBusy(): boolean {
  return hasUnsavedLeaveGuard() || isReloadBlocked() || Boolean(document.querySelector("[role=dialog]"));
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const studioMode = pathname.startsWith("/studio");
  const [studioHref, setStudioHref] = useState("/studio");
  const [staleBuild, setStaleBuild] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  useEffect(() => {
    const active = readActiveProjectId();
    setStudioHref(active ? `/studio?project=${active}` : "/studio");
  }, [pathname]);

  useEffect(() => {
    let cancelled = false;

    async function checkBuild(allowAutoReload: boolean) {
      const latest = await fetchLatestBuildId();
      if (cancelled || !latest) return;
      if (latest === BUILD_ID) {
        setStaleBuild(null);
        return;
      }
      if (allowAutoReload && !isUserBusy() && canAutoReload(latest)) {
        reloadIntoBuild(latest, false);
        return;
      }
      setStaleBuild(latest);
    }

    void checkBuild(true);
    const onFocus = () => {
      if (document.visibilityState === "visible") void checkBuild(true);
    };
    const timer = window.setInterval(() => void checkBuild(false), BUILD_CHECK_MS);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pathname]);

  function applyUpdate(target: string) {
    if (isReloadBlocked("recording") || isReloadBlocked("saving")) {
      setUpdateError("Wait for recording or saving to finish, then reload.");
      return;
    }
    const dirty = hasUnsavedLeaveGuard();
    if (!preserveWorkForReload()) {
      setUpdateError("Your changes could not be kept in this browser. Save them before reloading.");
      return;
    }
    reloadIntoBuild(target, dirty);
  }

  function confirmLeave(event: { preventDefault: () => void }) {
    if (!studioMode || !hasUnsavedLeaveGuard()) return;
    if (!window.confirm(LEAVE_WARNING)) {
      event.preventDefault();
    }
  }

  return (
    <div className={cn("bg-studio-bg text-zinc-100", studioMode ? "h-dvh overflow-hidden" : "min-h-screen")}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-amber-500 focus:px-3 focus:py-2 focus:text-zinc-950"
      >
        Skip to content
      </a>
      <div className={cn("flex", studioMode ? "h-full min-h-0" : "min-h-screen")}>
        <aside className="hidden w-60 shrink-0 border-r border-zinc-800/80 bg-[#0c0d11] md:flex md:flex-col">
          <div className="border-b border-zinc-800 px-5 py-5">
            <p className="text-[11px] uppercase tracking-[0.28em] text-amber-400/80">HUM2MUSIC</p>
            <h1 className="mt-1 text-lg font-semibold tracking-tight">Studio desk</h1>
            <p className="mt-1 text-xs text-zinc-500">Phase 3 · melody accuracy and tuning</p>
          </div>
          <nav className="flex flex-1 flex-col gap-1 p-3" aria-label="Primary">
            {NAV.map((item) => {
              const href = item.href === "/studio" ? studioHref : item.href;
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={href}
                  onClick={confirmLeave}
                  className={cn(
                    "rounded-lg px-3 py-2 text-sm transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400",
                    active ? "bg-amber-500/15 text-amber-300" : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="border-t border-zinc-800 p-4 text-xs leading-5 text-zinc-500">
            Local pYIN analysis extracts a hummed melody to Lead MIDI. Optional tuning never overwrites the original take.
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex items-center justify-between border-b border-zinc-800 bg-[#101218]/90 px-4 py-3 backdrop-blur md:px-6">
            <div>
              <p className="text-sm font-semibold md:hidden">HUM2MUSIC</p>
              <p className="hidden text-sm text-zinc-400 md:block">Professional music workspace</p>
            </div>
            <Link
              href={studioHref}
              onClick={confirmLeave}
              className="rounded-md bg-amber-500 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-amber-400"
            >
              Open Music Studio
            </Link>
          </header>
          <nav className="flex gap-2 overflow-x-auto border-b border-zinc-800 px-4 py-2 md:hidden" aria-label="Primary mobile">
            {NAV.map((item) => {
              const href = item.href === "/studio" ? studioHref : item.href;
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={href}
                  onClick={confirmLeave}
                  className={cn(
                    "whitespace-nowrap rounded-full px-3 py-1 text-xs",
                    active ? "bg-amber-500 text-zinc-950" : "bg-zinc-800 text-zinc-300",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          {staleBuild ? (
            <p className="shrink-0 border-b border-amber-700/60 bg-amber-950/40 px-4 py-2 text-sm text-amber-100" role="status">
              A newer version of HUM2MUSIC is available. {updateError ?? "Unsaved changes are kept and restored after reloading."}
              <button type="button" className="ml-2 underline" onClick={() => applyUpdate(staleBuild)}>
                Reload
              </button>
            </p>
          ) : null}
          <main id="main" className={cn("flex-1", studioMode ? "min-h-0 overflow-hidden p-2 md:p-3" : "px-4 py-6 md:px-8")}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
