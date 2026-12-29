"use client";

import { StudioTrack } from "@/lib/studio";
import { cn } from "@/lib/cn";

type Props = {
  tracks: StudioTrack[];
  selectedId: string;
  onSelect: (id: string) => void;
  onToggle: (id: string, key: "muted" | "solo" | "armed") => void;
  onVolume: (id: string, volume: number) => void;
};

export function TrackList({ tracks, selectedId, onSelect, onToggle, onVolume }: Props) {
  return (
    <div className="flex h-full flex-col border-r border-zinc-800 bg-[#0e1014]">
      <div className="flex h-8 items-center border-b border-zinc-800 px-3 text-[11px] uppercase tracking-[0.18em] text-zinc-500">
        Tracks
      </div>
      <ul className="flex-1 overflow-y-auto">
        {tracks.map((track) => {
          const selected = track.id === selectedId;
          return (
            <li key={track.id} className="h-16 border-b border-zinc-800/80">
              <div className={cn("flex h-full flex-col justify-center px-2", selected ? "bg-amber-500/10" : "hover:bg-zinc-900/80")}>
                <button
                  type="button"
                  onClick={() => onSelect(track.id)}
                  className="flex w-full items-center gap-2 text-left"
                  aria-current={selected ? "true" : undefined}
                >
                  <span className="h-6 w-1.5 rounded-full" style={{ background: track.color }} aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-zinc-100">{track.name}</span>
                    <span className="block truncate text-[11px] text-zinc-500">{track.instrumentId}</span>
                  </span>
                </button>
                <div className="mt-1 flex items-center gap-1 pl-3">
                  <TrackToggle label="M" pressed={track.muted} onClick={() => onToggle(track.id, "muted")} title="Mute" />
                  <TrackToggle label="S" pressed={track.solo} onClick={() => onToggle(track.id, "solo")} title="Solo" />
                  <TrackToggle label="R" pressed={track.armed} onClick={() => onToggle(track.id, "armed")} title="Arm" danger />
                  <label className="ml-auto flex items-center">
                    <span className="sr-only">{track.name} volume</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={track.volume}
                      onChange={(event) => onVolume(track.id, Number(event.target.value))}
                      className="w-14 accent-amber-500"
                    />
                  </label>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TrackToggle({
  label,
  pressed,
  onClick,
  title,
  danger,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  title: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={pressed}
      aria-label={title}
      onClick={onClick}
      className={cn(
        "h-5 w-5 rounded text-[10px] font-semibold",
        pressed ? (danger ? "bg-red-500 text-white" : "bg-amber-500 text-zinc-950") : "bg-zinc-800 text-zinc-400",
      )}
    >
      {label}
    </button>
  );
}
