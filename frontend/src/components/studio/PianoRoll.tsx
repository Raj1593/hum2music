"use client";

import { KeyboardEvent, useMemo, useState } from "react";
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

  function noteAt(pitch: number, step: number): MidiNote | undefined {
    return notes.find((note) => note.pitch === pitch && step >= note.startStep && step < note.startStep + note.durationSteps);
  }

  function toggle(pitch: number, step: number) {
    const existing = noteAt(pitch, step);
    if (existing) {
      onChange(notes.filter((note) => note.id !== existing.id));
      return;
    }
    onChange([
      ...notes,
      {
        id: `n-${pitch}-${step}-${Date.now()}`,
        pitch,
        startStep: step,
        durationSteps: 2,
        velocity: 96,
      },
    ]);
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
      toggle(cursor.pitch, cursor.step);
    }
  }

  return (
    <div className="flex h-full min-h-[280px] flex-col bg-[#0c0d11]">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <div>
          <h3 className="text-sm font-medium">Piano roll</h3>
          <p className="text-[11px] text-zinc-500">Local MIDI sketch. Notes are not synthesized in Phase 2.</p>
        </div>
        <p className="font-mono text-xs text-zinc-400" aria-live="polite">
          {midiName(cursor.pitch)} · step {cursor.step + 1}
        </p>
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
                  const active = Boolean(noteAt(pitch, step));
                  const focused = cursor.pitch === pitch && cursor.step === step;
                  return (
                    <button
                      key={step}
                      type="button"
                      role="gridcell"
                      aria-label={`${midiName(pitch)} step ${step + 1}${active ? " note" : ""}`}
                      aria-selected={active}
                      onClick={() => {
                        setCursor({ pitch, step });
                        toggle(pitch, step);
                      }}
                      className={cn(
                        "h-5 flex-1 border-b border-r",
                        step % 4 === 0 ? "border-zinc-700" : "border-zinc-800/70",
                        isBlackKey(pitch) ? "bg-[#12141a]" : "bg-[#16181f]",
                        active && "bg-amber-500",
                        focused && "ring-1 ring-inset ring-sky-400",
                      )}
                    />
                  );
                })}
                <div
                  className="pointer-events-none absolute inset-y-0 w-px bg-amber-300/80"
                  style={{ left: `${(playhead / TOTAL_STEPS) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
