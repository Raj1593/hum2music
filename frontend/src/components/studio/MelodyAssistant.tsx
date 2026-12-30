"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { DEFAULT_TUNING, type MelodySessionState } from "@/lib/session-store";
import type { ExtractedMidiNote, TuningOptions } from "@/lib/types";

type Props = {
  melody: MelodySessionState | null;
  tempoBpm: number;
  busy?: boolean;
  onTune: (options: TuningOptions) => Promise<void>;
  onApplyOriginal: () => void;
  onApplyCorrected: () => void;
};

const RESOLUTIONS: TuningOptions["quantize_resolution"][] = ["bar", "half", "quarter", "eighth", "sixteenth", "off"];

export function MelodyAssistant({ melody, tempoBpm, busy = false, onTune, onApplyOriginal, onApplyCorrected }: Props) {
  const [draft, setDraft] = useState<TuningOptions>(melody?.tuning ?? { ...DEFAULT_TUNING, tempo_bpm: tempoBpm });
  useEffect(() => {
    if (melody?.tuning) setDraft({ ...melody.tuning, tempo_bpm: tempoBpm });
  }, [melody?.tuning, tempoBpm]);
  const analysis = melody?.analysis ?? null;
  const original = useMemo(() => melody?.originalNotes ?? [], [melody?.originalNotes]);
  const corrected = melody?.correctedNotes ?? null;

  const comparison = useMemo(() => {
    if (!corrected) return [];
    const length = Math.max(original.length, corrected.length);
    return Array.from({ length }, (_, index) => ({
      original: original[index] ?? null,
      corrected: corrected[index] ?? null,
    }));
  }, [corrected, original]);

  if (!melody || original.length === 0) {
    return (
      <div className="flex h-full items-center px-4 text-sm text-zinc-400">
        Extract a melody from a Vocal / Hum take to inspect notes, confidence, and optional tuning.
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-3">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">Melody Tuning Assistant</h3>
          <p className="text-[11px] text-zinc-500">
            Original extraction stays available. Corrections are optional and never applied automatically.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={onApplyOriginal}>
            Write original to Lead
          </Button>
          <Button variant="primary" disabled={!corrected} onClick={onApplyCorrected}>
            Write corrected to Lead
          </Button>
        </div>
      </div>

      {analysis ? (
        <Panel className="mb-3 grid gap-2 p-3 text-xs text-zinc-300 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Duration" value={`${analysis.duration.toFixed(2)}s`} />
          <Stat
            label="Pitch range"
            value={
              analysis.pitch_min_note && analysis.pitch_max_note
                ? `${analysis.pitch_min_note}–${analysis.pitch_max_note}`
                : "None"
            }
          />
          <Stat label="Notes" value={String(analysis.note_count)} />
          <Stat
            label="Mean pitch confidence"
            value={
              analysis.average_pitch_confidence == null ? "n/a" : analysis.average_pitch_confidence.toFixed(2)
            }
          />
          <Stat label="Unvoiced frames" value={`${Math.round(analysis.unvoiced_ratio * 100)}%`} />
          <Stat label="Uncertain notes" value={String(analysis.uncertain_note_count)} />
          <Stat label="Status" value={analysis.processing_status} />
          <Stat label="Algorithm" value={analysis.algorithm} />
          <p className="sm:col-span-2 lg:col-span-4 text-[11px] leading-5 text-zinc-500">
            {analysis.average_pitch_confidence_definition}
          </p>
        </Panel>
      ) : null}

      <Panel className="mb-3 space-y-3 p-3">
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs text-zinc-400">
            Reference A4 (Hz)
            <input
              type="number"
              min={400}
              max={480}
              step={0.1}
              value={draft.reference_hz}
              onChange={(event) => setDraft((current) => ({ ...current, reference_hz: Number(event.target.value) || 440 }))}
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-zinc-100"
            />
          </label>
          <label className="text-xs text-zinc-400">
            Correction strength
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={draft.correction_strength}
              onChange={(event) =>
                setDraft((current) => ({ ...current, correction_strength: Number(event.target.value) }))
              }
              className="mt-2 w-full accent-amber-500"
            />
            <span className="text-[11px] text-zinc-500">{draft.correction_strength.toFixed(2)}</span>
          </label>
          <label className="text-xs text-zinc-400">
            Quantize resolution
            <select
              value={draft.quantize_resolution}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  quantize_resolution: event.target.value as TuningOptions["quantize_resolution"],
                }))
              }
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-zinc-100"
            >
              {RESOLUTIONS.map((resolution) => (
                <option key={resolution} value={resolution}>
                  {resolution}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-zinc-400">
            Estimated key
            <p className="mt-2 text-sm text-zinc-200">
              {melody.key?.accepted && melody.key.label
                ? `${melody.key.label} (${melody.key.confidence.toFixed(2)})`
                : `Uncertain${melody.key ? ` (${melody.key.confidence.toFixed(2)})` : ""}`}
            </p>
          </label>
        </div>
        <div className="flex flex-wrap gap-4 text-xs text-zinc-300">
          <Toggle
            label="Pitch correction"
            checked={draft.apply_pitch_correction}
            onChange={(checked) => setDraft((current) => ({ ...current, apply_pitch_correction: checked }))}
          />
          <Toggle
            label="Scale-aware correction"
            checked={draft.apply_scale_correction}
            onChange={(checked) => setDraft((current) => ({ ...current, apply_scale_correction: checked }))}
          />
          <Toggle
            label="Timing quantization"
            checked={draft.quantize}
            onChange={(checked) => setDraft((current) => ({ ...current, quantize: checked }))}
          />
          <Toggle
            label="Preserve vibrato / expression"
            checked={draft.preserve_expression}
            onChange={(checked) => setDraft((current) => ({ ...current, preserve_expression: checked }))}
          />
        </div>
        <Button
          variant="subtle"
          disabled={busy}
          onClick={() => void onTune({ ...draft, tempo_bpm: tempoBpm })}
        >
          {busy ? "Updating correction…" : "Preview correction"}
        </Button>
      </Panel>

      <div className="grid gap-3 lg:grid-cols-2">
        <NoteTable title="Original notes" notes={original} />
        <NoteTable title="Corrected notes" notes={corrected ?? []} empty="Preview a correction to compare." />
      </div>

      {comparison.length > 0 ? (
        <Panel className="mt-3 overflow-auto p-3">
          <h4 className="mb-2 text-xs uppercase tracking-wide text-zinc-500">Original vs corrected</h4>
          <table className="w-full text-left text-xs text-zinc-300">
            <thead className="text-zinc-500">
              <tr>
                <th className="py-1 pr-2">Original</th>
                <th className="py-1 pr-2">Corrected</th>
                <th className="py-1">Start</th>
              </tr>
            </thead>
            <tbody>
              {comparison.map((row, index) => (
                <tr key={index} className="border-t border-zinc-800">
                  <td className="py-1 pr-2">{formatNote(row.original)}</td>
                  <td className="py-1 pr-2">{formatNote(row.corrected)}</td>
                  <td className="py-1">{(row.corrected ?? row.original)?.start.toFixed(2) ?? "—"}s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      ) : null}

      {analysis?.uncertain_sections?.length ? (
        <Panel className="mt-3 p-3">
          <h4 className="mb-2 text-xs uppercase tracking-wide text-zinc-500">Unvoiced or uncertain sections</h4>
          <ul className="space-y-1 text-xs text-zinc-400">
            {analysis.uncertain_sections.slice(0, 12).map((section, index) => (
              <li key={`${section.start}-${index}`}>
                {section.start.toFixed(2)}–{section.end.toFixed(2)}s · {section.reason}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wide text-zinc-500">{label}</p>
      <p className="text-sm text-zinc-100">{value}</p>
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="inline-flex items-center gap-2">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

function NoteTable({
  title,
  notes,
  empty = "No notes.",
}: {
  title: string;
  notes: ExtractedMidiNote[];
  empty?: string;
}) {
  return (
    <Panel className="overflow-auto p-3">
      <h4 className="mb-2 text-xs uppercase tracking-wide text-zinc-500">{title}</h4>
      {notes.length === 0 ? (
        <p className="text-xs text-zinc-500">{empty}</p>
      ) : (
        <table className="w-full text-left text-xs text-zinc-300">
          <thead className="text-zinc-500">
            <tr>
              <th className="py-1 pr-2">Note</th>
              <th className="py-1 pr-2">Start</th>
              <th className="py-1 pr-2">Dur</th>
              <th className="py-1 pr-2">Conf</th>
              <th className="py-1">Cents</th>
            </tr>
          </thead>
          <tbody>
            {notes.map((note, index) => (
              <tr key={`${note.name}-${note.start}-${index}`} className={note.uncertain ? "text-rose-300" : undefined}>
                <td className="py-1 pr-2">{note.name}</td>
                <td className="py-1 pr-2">{note.start.toFixed(2)}</td>
                <td className="py-1 pr-2">{note.duration.toFixed(2)}</td>
                <td className="py-1 pr-2">{note.confidence.toFixed(2)}</td>
                <td className="py-1">{note.cents_offset == null ? "—" : note.cents_offset.toFixed(0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function formatNote(note: ExtractedMidiNote | null): string {
  if (!note) return "—";
  return `${note.name}${note.uncertain ? " ?" : ""}`;
}
