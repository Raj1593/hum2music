"use client";

import { Button } from "@/components/ui/Button";
import { formatTimecode } from "@/lib/studio";

type Props = {
  playing: boolean;
  looping: boolean;
  tempoBpm: number;
  playhead: number;
  masterVolume: number;
  pianoStatus: string;
  projectName: string;
  onPlayToggle: () => void;
  onStop: () => void;
  onLoopToggle: () => void;
  onTempoChange: (bpm: number) => void;
  onMasterVolume: (volume: number) => void;
};

export function TransportBar({
  playing,
  looping,
  tempoBpm,
  playhead,
  masterVolume,
  pianoStatus,
  projectName,
  onPlayToggle,
  onStop,
  onLoopToggle,
  onTempoChange,
  onMasterVolume,
}: Props) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-800 bg-[#101218] px-3 py-2">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-zinc-100">{projectName}</p>
        <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">Arrangement</p>
      </div>
      <div className="flex items-center gap-1" role="group" aria-label="Transport">
        <Button variant="subtle" aria-pressed={playing} onClick={onPlayToggle} aria-label={playing ? "Pause" : "Play"}>
          {playing ? "Pause" : "Play"}
        </Button>
        <Button variant="ghost" onClick={onStop} aria-label="Stop and return to start">
          Stop
        </Button>
        <Button variant={looping ? "primary" : "ghost"} aria-pressed={looping} onClick={onLoopToggle}>
          Loop
        </Button>
      </div>
      <div className="rounded-md border border-zinc-800 bg-black px-3 py-1 font-mono text-lg tabular-nums text-amber-300" aria-live="polite">
        {formatTimecode(playhead, tempoBpm)}
      </div>
      <label className="flex items-center gap-2 text-xs text-zinc-400">
        BPM
        <input
          type="number"
          min={40}
          max={240}
          value={tempoBpm}
          onChange={(event) => onTempoChange(Number(event.target.value))}
          className="w-16 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-sm text-zinc-100"
        />
      </label>
      <label className="flex items-center gap-2 text-xs text-zinc-400">
        Master
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={masterVolume}
          title="Master output volume"
          onChange={(event) => onMasterVolume(Number(event.target.value))}
          className="w-20 accent-amber-500"
        />
      </label>
      <p className="ml-auto text-xs text-zinc-500">
        {pianoStatus} Extract Melody writes Lead MIDI from a hum.
      </p>
    </div>
  );
}
