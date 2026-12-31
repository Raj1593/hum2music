"use client";

import { Button } from "@/components/ui/Button";
import { formatTimecode } from "@/lib/studio";

export type SaveStatus = "saved" | "unsaved" | "saving" | "failed";

type Props = {
  playing: boolean;
  looping: boolean;
  tempoBpm: number;
  playhead: number;
  masterVolume: number;
  pianoStatus: string;
  onRetryPiano?: () => void;
  projectName: string;
  saveStatus: SaveStatus;
  saveError: string | null;
  saveNotice: string | null;
  conflict: boolean;
  onPlayToggle: () => void;
  onStop: () => void;
  onLoopToggle: () => void;
  onTempoChange: (bpm: number) => void;
  onMasterVolume: (volume: number) => void;
  onSave: () => void;
  onSaveAs: () => void;
  onExportMidi: () => void;
  onRetrySave: () => void;
  onReloadSaved: () => void;
};

const STATUS_LABEL: Record<SaveStatus, string> = {
  saved: "Saved",
  unsaved: "Unsaved changes",
  saving: "Saving",
  failed: "Save failed",
};

export function TransportBar({
  playing,
  looping,
  tempoBpm,
  playhead,
  masterVolume,
  pianoStatus,
  onRetryPiano,
  projectName,
  saveStatus,
  saveError,
  saveNotice,
  conflict,
  onPlayToggle,
  onStop,
  onLoopToggle,
  onTempoChange,
  onMasterVolume,
  onSave,
  onSaveAs,
  onExportMidi,
  onRetrySave,
  onReloadSaved,
}: Props) {
  const statusClass =
    saveStatus === "saved"
      ? "text-emerald-400"
      : saveStatus === "saving"
        ? "text-amber-300"
        : saveStatus === "failed"
          ? "text-red-300"
          : "text-amber-200";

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
      <div className="flex items-center gap-1" role="group" aria-label="Project save">
        <Button onClick={onSave} disabled={saveStatus === "saving"} aria-label="Save project">
          Save
        </Button>
        <Button variant="ghost" onClick={onSaveAs} disabled={saveStatus === "saving"}>
          Save As
        </Button>
        <Button variant="ghost" onClick={onExportMidi} aria-label="Export MIDI">
          Export MIDI
        </Button>
        <p className={`min-w-[8.5rem] text-xs font-medium ${statusClass}`} aria-live="polite">
          {STATUS_LABEL[saveStatus]}
        </p>
        {saveStatus === "failed" ? (
          <Button variant="subtle" onClick={onRetrySave}>
            Retry
          </Button>
        ) : null}
        {conflict ? (
          <Button variant="ghost" onClick={onReloadSaved}>
            Reload saved
          </Button>
        ) : null}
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
      {onRetryPiano ? (
        <p className="ml-auto text-xs text-amber-300" data-testid="piano-status" aria-live="polite">
          {saveStatus === "failed" && saveError ? <span className="text-red-400">{saveError} </span> : null}
          {pianoStatus}{" "}
          <button type="button" className="underline" onClick={onRetryPiano}>
            Retry loading
          </button>
        </p>
      ) : (
        <p className={`ml-auto text-xs ${saveNotice ? "text-emerald-400" : "text-zinc-500"}`} data-testid="piano-status" aria-live="polite">
          {saveStatus === "failed" ? saveError : saveNotice ?? `${pianoStatus} Extract Melody writes Lead MIDI from a hum.`}
        </p>
      )}
    </div>
  );
}
