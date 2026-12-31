"use client";

import type { RefObject, UIEventHandler } from "react";
import {
  BEATS_PER_BAR,
  MIN_ARRANGEMENT_BARS,
  STEPS_PER_BEAT,
  StudioTrack,
  TOTAL_STEPS,
  TRACK_LANE_HEIGHT,
  barsForSteps,
  trackAudible,
} from "@/lib/studio";

type Props = {
  tracks: StudioTrack[];
  selectedId: string;
  playhead: number;
  arrangementSteps?: number;
  lanesRef?: RefObject<HTMLDivElement | null>;
  onLanesScroll?: UIEventHandler<HTMLDivElement>;
  onSelect: (id: string) => void;
  onSeek: (step: number) => void;
};

export function Timeline({
  tracks,
  selectedId,
  playhead,
  arrangementSteps = TOTAL_STEPS,
  lanesRef,
  onLanesScroll,
  onSelect,
  onSeek,
}: Props) {
  const totalSteps = Math.max(TOTAL_STEPS, arrangementSteps);
  const arrangementBars = Math.max(MIN_ARRANGEMENT_BARS, barsForSteps(totalSteps));
  const bars = Array.from({ length: arrangementBars }, (_, index) => index + 1);
  const minWidth = Math.max(720, arrangementBars * 72);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0c10]">
      <div className="relative h-8 shrink-0 overflow-x-auto border-b border-zinc-800">
        <div className="relative h-full" style={{ minWidth }}>
          <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${arrangementBars}, minmax(0, 1fr))` }}>
            {bars.map((bar) => (
              <button
                key={bar}
                type="button"
                className="border-r border-zinc-800 px-2 text-left text-[11px] text-zinc-500 hover:bg-zinc-900"
                onClick={() => onSeek((bar - 1) * BEATS_PER_BAR * STEPS_PER_BEAT)}
              >
                {bar}
              </button>
            ))}
          </div>
          <Playhead playhead={playhead} totalSteps={totalSteps} />
        </div>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={lanesRef} onScroll={onLanesScroll} className="h-full overflow-auto">
          <div className="relative min-h-full" style={{ minWidth }}>
            {tracks.map((track) => {
              const audible = trackAudible(track, tracks);
              return (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => onSelect(track.id)}
                  className={`relative flex w-full items-center overflow-hidden border-b border-zinc-800/80 ${
                    track.id === selectedId ? "bg-white/[0.03]" : ""
                  }`}
                  style={{ height: TRACK_LANE_HEIGHT }}
                  aria-label={`${track.name} lane`}
                >
                  <div
                    className="pointer-events-none absolute inset-0 opacity-40"
                    style={{
                      backgroundImage: `repeating-linear-gradient(90deg, transparent 0, transparent calc(${100 / arrangementBars}% - 1px), #27272a calc(${100 / arrangementBars}% - 1px), #27272a ${100 / arrangementBars}%)`,
                    }}
                  />
                  {track.clips.map((clip) => (
                    <span
                      key={clip.id}
                      className="absolute top-3 h-10 rounded-md px-2 text-left text-[11px] font-medium text-zinc-950"
                      style={{
                        left: `${(clip.startStep / totalSteps) * 100}%`,
                        width: `${(clip.lengthSteps / totalSteps) * 100}%`,
                        background: audible ? track.color : "#3f3f46",
                        opacity: audible ? 0.92 : 0.55,
                      }}
                    >
                      {clip.label}
                    </span>
                  ))}
                  {track.clips.length === 0 ? (
                    <span className="relative z-10 px-3 text-xs text-zinc-600">Empty lane — record or import audio</span>
                  ) : null}
                </button>
              );
            })}
            <Playhead playhead={playhead} totalSteps={totalSteps} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Playhead({ playhead, totalSteps }: { playhead: number; totalSteps: number }) {
  return (
    <div
      className="pointer-events-none absolute inset-y-0 z-20 w-px bg-amber-400"
      style={{ left: `${(Math.min(playhead, totalSteps) / totalSteps) * 100}%` }}
      aria-hidden
    />
  );
}
