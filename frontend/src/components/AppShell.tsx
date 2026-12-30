"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode } from "react";
import { cn } from "@/lib/cn";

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
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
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
              href="/studio"
              className="rounded-md bg-amber-500 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-amber-400"
            >
              Open Music Studio
            </Link>
          </header>
          <nav className="flex gap-2 overflow-x-auto border-b border-zinc-800 px-4 py-2 md:hidden" aria-label="Primary mobile">
            {NAV.map((item) => {
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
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
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
