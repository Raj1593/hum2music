import { cn } from "@/lib/cn";

type Tone = "neutral" | "ok" | "warn" | "live";

const TONES: Record<Tone, string> = {
  neutral: "bg-zinc-800 text-zinc-300",
  ok: "bg-emerald-500/15 text-emerald-300",
  warn: "bg-amber-500/15 text-amber-300",
  live: "bg-red-500/15 text-red-300",
};

export function Badge({ children, tone = "neutral" }: { children: string; tone?: Tone }) {
  return (
    <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide", TONES[tone])}>
      {children}
    </span>
  );
}
