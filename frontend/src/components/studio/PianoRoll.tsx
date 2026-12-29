"use client";

import { KeyboardEvent, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { MidiNote, PIANO_HIGH, PIANO_LOW, TOTAL_STEPS, isBlackKey, midiName } from "@/lib/studio";
import { cn } from "@/lib/cn";

type Props = {
  notes: MidiNote[];
  playhead: number;
  onChange: (notes: MidiNote[]) => void;
};

export function PianoRoll({ notes, playhead, onChange }: Props) {
  const pitches = useMemo(() => {
    const rows: number[] = [];
    for (let pitch = PIANO_HIGH; pitch >= PIANO_LOW; pitch -= 1) rows.push(pitch);
    return rows;
  }, []);
  const [cursor, setCursor] = useState({ pitch: 60, step: 0 });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedId && !notes.some((note) => note.id === selectedId)) {
      setSelectedId(null);
    }
  }, [notes, selectedId]);

  function noteAt(pitch: number, step: number): MidiNote | undefined {
    return notes.find((note) => note.pitch === pitch && step >= note.startStep && step < note.startStep + note.durationSteps);
  }

  function createOrSelect(pitch: number, step: number) {
    const existing = noteAt(pitch, step);
    if (existing) {
      setSelectedId(existing.id);
      return;
    }
    const note: MidiNote = {
      id: `n-${pitch}-${step}-${Date.now()}`,
      pitch,
      startStep: step,
      durationSteps: 2,
      velocity: 96,
    };
    onChange([...notes, note]);
    setSelectedId(note.id);
  }

  function deleteSelected() {
    if (!selectedId) return;
    onChange(notes.filter((note) => note.id !== selectedId));
    setSelectedId(null);
  }

  function resizeSelected(delta: number) {
    if (!selectedId) return;
    onChange(
      notes.map((note) =>
        note.id === selectedId
          ? { ...note, durationSteps: Math.max(1, Math.min(TOTAL_STEPS - note.startStep, note.durationSteps + delta)) }
          : note,
      ),
    );
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((current) => ({ ...current, pitch: Math.min(PIANO_HIGH, current.pitch + 1) }));
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((current) => ({ ...current, pitch: Math.max(PIANO_LOW, current.pitch - 1) }));
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setCursor((current) => ({ ...current, step: Math.max(0, current.step - 1) }));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setCursor((current) => ({ ...current, step: Math.min(TOTAL_STEPS - 1, current.step + 1) }));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      createOrSelect(cursor.pitch, cursor.step);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteSelected();
    } else if (event.key === "[") {
      event.preventDefault();
      resizeSelected(-1);
    } else if (event.key === "]") {
      event.preventDefault();
      resizeSelected(1);
    }
  }

  const selected = notes.find((note) => note.id === selectedId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0c0d11]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
        <div>
          <h3 className="text-sm font-medium">Piano roll</h3>
          <p className="text-[11px] text-zinc-500">
            Notes belong to the selected track, persist in this browser, and play through the Web Audio preview synth.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <p className="font-mono text-xs text-zinc-400" aria-live="polite">
            {selected ? `${midiName(selected.pitch)} · ${selected.durationSteps} steps` : `${midiName(cursor.pitch)} · step ${cursor.step + 1}`}
          </p>
          <Button variant="ghost" onClick={() => resizeSelected(-1)} disabled={!selected}>
            Shorter
          </Button>
          <Button variant="ghost" onClick={() => resizeSelected(1)} disabled={!selected}>
            Longer
          </Button>
          <Button variant="ghost" onClick={deleteSelected} disabled={!selected}>
            Delete
          </Button>
        </div>
      </div>
      <div
        role="grid"
        aria-label="MIDI piano roll"
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
      >
        <div className="min-w-[720px]">
          {pitches.map((pitch) => (
            <div key={pitch} role="row" className="flex h-5">
              <div
                className={cn(
                  "sticky left-0 z-10 w-12 shrink-0 border-b border-r border-zinc-800 px-1 text-[10px] leading-5",
                  isBlackKey(pitch) ? "bg-zinc-900 text-zinc-400" : "bg-zinc-100 text-zinc-900",
                )}
              >
                {midiName(pitch)}
              </div>
              <div className="relative flex flex-1">
                {Array.from({ length: TOTAL_STEPS }, (_, step) => {
                  const note = noteAt(pitch, step);
                  const active = Boolean(note);
                  const focused = cursor.pitch === pitch && cursor.step === step;
                  const selectedCell = note?.id === selectedId;
                  return (
                    <button
                      key={step}
                      type="button"
                      role="gridcell"
                      aria-label={`${midiName(pitch)} step ${step + 1}${active ? " note" : ""}`}
                      aria-selected={active}
                      onClick={() => {
                        setCursor({ pitch, step });
                        createOrSelect(pitch, step);
                      }}
                      className={cn(
                        "h-5 flex-1 border-b border-r",
                        step % 4 === 0 ? "border-zinc-700" : "border-zinc-800/70",
                        isBlackKey(pitch) ? "bg-[#12141a]" : "bg-[#16181f]",
                        active && "bg-amber-500",
                        selectedCell && "bg-amber-300",
                        focused && "ring-1 ring-inset ring-sky-400",
                      )}
                    />
                  );
                })}
                <div
                  className="pointer-events-none absolute inset-y-0 w-px bg-amber-300/80"
                  style={{ left: `${(Math.min(playhead, TOTAL_STEPS) / TOTAL_STEPS) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
