"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode, useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { hasUnsavedLeaveGuard, LEAVE_WARNING } from "@/lib/leave-guard";
import { readActiveProjectId } from "@/lib/session-store";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/studio", label: "Music Studio" },
  { href: "/record", label: "Record" },
  { href: "/library", label: "Instrument Library" },
  { href: "/settings", label: "Audio Settings" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const studioMode = pathname.startsWith("/studio");
  const [studioHref, setStudioHref] = useState("/studio");
  const [staleBuild, setStaleBuild] = useState(false);

  useEffect(() => {
    const active = readActiveProjectId();
    setStudioHref(active ? `/studio?project=${active}` : "/studio");
  }, [pathname]);

  useEffect(() => {
    let cancelled = false;

    async function checkBuild() {
      try {
        const response = await fetch(`${window.location.pathname}${window.location.search}`, { cache: "no-store" });
        const html = await response.text();
        const latest = html.match(/\/_next\/static\/chunks\/app\/layout-[a-z0-9]+\.js/)?.[0];
        const loaded = performance
          .getEntriesByType("resource")
          .map((entry) => entry.name)
          .find((name) => name.includes("/_next/static/chunks/app/layout-"));
        if (cancelled || !latest || !loaded || loaded.includes(latest)) return;
        if (!hasUnsavedLeaveGuard()) {
          window.location.reload();
          return;
        }
        setStaleBuild(true);
      } catch {
        // Keep the current tab running if the freshness check cannot reach the app.
      }
    }

    void checkBuild();
    const onFocus = () => {
      void checkBuild();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pathname]);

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
          <main id="main" className={cn("flex-1", studioMode ? "min-h-0 overflow-hidden p-2 md:p-3" : "px-4 py-6 md:px-8")}>
            {staleBuild ? (
              <p className="mb-2 rounded-md border border-amber-700/60 bg-amber-950/40 px-3 py-2 text-sm text-amber-100" role="status">
                A newer studio build is available. Reload this tab to use the current Save and Save As.
                <button type="button" className="ml-2 underline" onClick={() => window.location.reload()}>
                  Reload
                </button>
              </p>
            ) : null}
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
