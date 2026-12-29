"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode } from "react";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/studio", label: "Music Studio" },
  { href: "/library", label: "Instrument Library" },
  { href: "/settings", label: "Settings" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-studio-bg text-zinc-100">
      <div className="flex min-h-screen">
        <aside className="hidden w-64 shrink-0 border-r border-zinc-800/80 bg-studio-panel md:flex md:flex-col">
          <div className="border-b border-zinc-800 px-5 py-6">
            <p className="text-[11px] uppercase tracking-[0.28em] text-amber-400/80">Studio</p>
            <h1 className="mt-1 font-[family-name:var(--font-geist-sans)] text-xl font-semibold tracking-tight">
              HUM2MUSIC
            </h1>
            <p className="mt-1 text-xs text-zinc-500">Phase 1 · production foundation</p>
          </div>
          <nav className="flex flex-1 flex-col gap-1 p-3">
            {NAV.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`rounded-lg px-3 py-2 text-sm transition ${
                    active
                      ? "bg-amber-500/15 text-amber-300"
                      : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="border-t border-zinc-800 p-4 text-xs text-zinc-500">
            Local + cloud hybrid. No paid APIs in Phase 1.
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center justify-between border-b border-zinc-800 bg-studio-panel/80 px-4 py-3 backdrop-blur md:px-8">
            <div className="md:hidden">
              <p className="text-sm font-semibold">HUM2MUSIC</p>
            </div>
            <div className="hidden text-sm text-zinc-400 md:block">Session console</div>
            <Link
              href="/studio"
              className="rounded-md bg-amber-500 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-amber-400"
            >
              Open Music Studio
            </Link>
          </header>
          <nav className="flex gap-2 overflow-x-auto border-b border-zinc-800 px-4 py-2 md:hidden">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`whitespace-nowrap rounded-full px-3 py-1 text-xs ${
                  pathname === item.href ? "bg-amber-500 text-zinc-950" : "bg-zinc-800 text-zinc-300"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <main className="flex-1 px-4 py-6 md:px-8">{children}</main>
        </div>
      </div>
    </div>
  );
}
