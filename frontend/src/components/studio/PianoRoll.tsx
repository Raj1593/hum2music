"use client";

import { KeyboardEvent, PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { clampNote, cloneNotes, SNAP_OPTIONS, snapValue, type SnapResolution } from "@/lib/piano-roll";
import { MidiNote, PIANO_HIGH, PIANO_LOW, TOTAL_STEPS, isBlackKey, midiName } from "@/lib/studio";
import { cn } from "@/lib/cn";

type Props = {
  notes: MidiNote[];
  playhead: number;
  arrangementSteps?: number;
  onChange: (notes: MidiNote[]) => void;
};

type DragMode = "move" | "resize-start" | "resize-end";

type DragState = {
  mode: DragMode;
  pointerId: number;
  originX: number;
  originY: number;
  startNotes: MidiNote[];
  selectedIds: string[];
};

const ROW_HEIGHT = 22;
const LABEL_WIDTH = 48;

export function PianoRoll({ notes, playhead, arrangementSteps = TOTAL_STEPS, onChange }: Props) {
  const totalSteps = Math.max(TOTAL_STEPS, arrangementSteps);
  const pitches = useMemo(() => {
    const rows: number[] = [];
    for (let pitch = PIANO_HIGH; pitch >= PIANO_LOW; pitch -= 1) rows.push(pitch);
    return rows;
  }, []);
  const [cursor, setCursor] = useState({ pitch: 60, step: 0 });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [snap, setSnap] = useState<SnapResolution>("sixteenth");
  const [draftNotes, setDraftNotes] = useState<MidiNote[] | null>(null);
  const [velocityDraft, setVelocityDraft] = useState<number | null>(null);
  const [history, setHistory] = useState<{ past: MidiNote[][]; future: MidiNote[][] }>({ past: [], future: [] });
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const draftRef = useRef<MidiNote[] | null>(null);
  const notesRef = useRef(notes);
  const emittedRef = useRef<string>("");
  const suppressClickRef = useRef(false);
  notesRef.current = notes;

  const visibleNotes = draftNotes ?? notes;
  const selectedNotes = visibleNotes.filter((note) => selectedIds.includes(note.id));
  const primary = selectedNotes[0] ?? null;

  useEffect(() => {
    const signature = notes.map((note) => note.id).join("|");
    if (emittedRef.current && signature !== emittedRef.current && !dragRef.current) {
      setHistory({ past: [], future: [] });
    }
    setSelectedIds((current) => current.filter((id) => notes.some((note) => note.id === id)));
  }, [notes]);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const selected = notes.find((note) => selectedIds.includes(note.id));
    const focusPitch = selected?.pitch ?? notes[0]?.pitch ?? 60;
    const row = PIANO_HIGH - focusPitch;
    grid.scrollTop = Math.max(0, row * ROW_HEIGHT - grid.clientHeight / 2);
  }, [notes, selectedIds]);

  function commit(next: MidiNote[], recordHistory = true) {
    const clamped = next.map(clampNote);
    if (recordHistory) {
      setHistory((current) => ({ past: [...current.past, cloneNotes(notesRef.current)], future: [] }));
    }
    emittedRef.current = clamped.map((note) => note.id).join("|");
    onChange(clamped);
    setDraftNotes(null);
  }

  function undo() {
    const previous = history.past[history.past.length - 1];
    if (!previous) return;
    emittedRef.current = previous.map((note) => note.id).join("|");
    setHistory({ past: history.past.slice(0, -1), future: [cloneNotes(notesRef.current), ...history.future] });
    onChange(cloneNotes(previous));
  }

  function redo() {
    const next = history.future[0];
    if (!next) return;
    emittedRef.current = next.map((note) => note.id).join("|");
    setHistory({ past: [...history.past, cloneNotes(notesRef.current)], future: history.future.slice(1) });
    onChange(cloneNotes(next));
  }

  function noteAt(pitch: number, step: number): MidiNote | undefined {
    return visibleNotes.find(
      (note) => note.pitch === pitch && step >= note.startStep && step < note.startStep + note.durationSteps,
    );
  }

  function createOrSelect(pitch: number, step: number, additive: boolean) {
    const existing = noteAt(pitch, step);
    if (existing) {
      setSelectedIds((current) => {
        if (additive) {
          return current.includes(existing.id) ? current.filter((id) => id !== existing.id) : [...current, existing.id];
        }
        return [existing.id];
      });
      return;
    }
    const startStep = snapValue(step, snap);
    const note: MidiNote = clampNote({
      id: `n-${pitch}-${startStep}-${Date.now()}`,
      pitch,
      startStep,
      durationSteps: snap === "off" ? 1 : Math.max(1, SNAP_OPTIONS.find((item) => item.id === snap)?.steps ?? 1),
      velocity: 96,
    });
    commit([...notes, note]);
    setSelectedIds([note.id]);
  }

  function deleteSelected() {
    if (selectedIds.length === 0) return;
    commit(notes.filter((note) => !selectedIds.includes(note.id)));
    setSelectedIds([]);
  }

  function duplicateSelected() {
    if (selectedNotes.length === 0) return;
    const copies = selectedNotes.map((note, index) =>
      clampNote({
        ...note,
        id: `dup-${note.id}-${Date.now()}-${index}`,
        startStep: note.startStep + note.durationSteps,
      }),
    );
    commit([...notes, ...copies]);
    setSelectedIds(copies.map((note) => note.id));
  }

  function resizeSelected(delta: number) {
    if (selectedIds.length === 0) return;
    commit(
      notes.map((note) =>
        selectedIds.includes(note.id) ? { ...note, durationSteps: note.durationSteps + delta } : note,
      ),
    );
  }

  function previewVelocity(velocity: number) {
    setVelocityDraft(velocity);
  }

  function commitVelocity() {
    if (velocityDraft == null || selectedIds.length === 0) {
      setVelocityDraft(null);
      return;
    }
    const unchanged = selectedNotes.every((note) => note.velocity === velocityDraft);
    if (!unchanged) {
      commit(notes.map((note) => (selectedIds.includes(note.id) ? { ...note, velocity: velocityDraft } : note)));
    }
    setVelocityDraft(null);
  }

  function beginDrag(event: PointerEvent<HTMLElement>, note: MidiNote, mode: DragMode) {
    event.preventDefault();
    event.stopPropagation();
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const nextSelected = additive
      ? selectedIds.includes(note.id)
        ? selectedIds
        : [...selectedIds, note.id]
      : selectedIds.includes(note.id)
        ? selectedIds
        : [note.id];
    setSelectedIds(nextSelected);
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      startNotes: cloneNotes(notes),
      selectedIds: nextSelected,
    };
    suppressClickRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function updateDrag(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const grid = gridRef.current;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const width = Math.max(1, rect.width - LABEL_WIDTH);
    const deltaSteps = ((event.clientX - drag.originX) / width) * totalSteps;
    const deltaPitch = -Math.round((event.clientY - drag.originY) / ROW_HEIGHT);
    const next = drag.startNotes.map((note) => {
      if (!drag.selectedIds.includes(note.id)) return note;
      if (drag.mode === "move") {
        const startStep = snapValue(note.startStep + deltaSteps, snap);
        return clampNote({ ...note, startStep, pitch: note.pitch + deltaPitch });
      }
      if (drag.mode === "resize-end") {
        const end = snapValue(note.startStep + note.durationSteps + deltaSteps, snap);
        return clampNote({ ...note, durationSteps: Math.max(0.25, end - note.startStep) });
      }
      const startStep = snapValue(note.startStep + deltaSteps, snap);
      const end = note.startStep + note.durationSteps;
      return clampNote({ ...note, startStep, durationSteps: Math.max(0.25, end - startStep) });
    });
    draftRef.current = next;
    setDraftNotes(next);
  }

  function endDrag(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (draftRef.current) {
      commit(draftRef.current);
    }
    draftRef.current = null;
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === "z" && !event.shiftKey) {
      event.preventDefault();
      undo();
      return;
    }
    if (modifier && (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))) {
      event.preventDefault();
      redo();
      return;
    }
    if (modifier && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setSelectedIds(notes.map((note) => note.id));
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setSelectedIds([]);
      return;
    }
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
      setCursor((current) => ({ ...current, step: Math.min(totalSteps - 1, current.step + 1) }));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      createOrSelect(cursor.pitch, cursor.step, false);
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0c0d11]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
        <div>
          <h3 className="text-sm font-medium">Piano roll</h3>
          <p className="text-[11px] text-zinc-500">
            Drag notes to move pitch and timing. Drag edges to resize. Shift-click to multi-select.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-[11px] text-zinc-400">
            Snap
            <select
              value={snap}
              onChange={(event) => setSnap(event.target.value as SnapResolution)}
              className="rounded border border-zinc-700 bg-zinc-950 px-1 py-1 text-xs text-zinc-200"
              title="Grid snap resolution"
            >
              {SNAP_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-[11px] text-zinc-400">
            Vel
            <input
              type="range"
              min={1}
              max={127}
              value={velocityDraft ?? primary?.velocity ?? 96}
              disabled={!primary}
              title="MIDI velocity for selected notes"
              onChange={(event) => previewVelocity(Number(event.target.value))}
              onPointerUp={commitVelocity}
              onKeyUp={commitVelocity}
              className="w-16 accent-amber-500"
            />
          </label>
          <p className="font-mono text-xs text-zinc-400" aria-live="polite">
            {primary
              ? `${midiName(primary.pitch)} · ${primary.durationSteps.toFixed(2)} steps · vel ${primary.velocity}`
              : `${midiName(cursor.pitch)} · step ${cursor.step + 1}`}
          </p>
          <Button variant="ghost" onClick={undo} disabled={history.past.length === 0} title="Undo (Ctrl+Z)">
            Undo
          </Button>
          <Button variant="ghost" onClick={redo} disabled={history.future.length === 0} title="Redo (Ctrl+Y)">
            Redo
          </Button>
          <Button variant="ghost" onClick={() => setSelectedIds(notes.map((note) => note.id))} disabled={notes.length === 0} title="Select all (Ctrl+A)">
            All
          </Button>
          <Button variant="ghost" onClick={duplicateSelected} disabled={selectedIds.length === 0} title="Duplicate selected notes">
            Duplicate
          </Button>
          <Button variant="ghost" onClick={() => resizeSelected(-1)} disabled={selectedIds.length === 0}>
            Shorter
          </Button>
          <Button variant="ghost" onClick={() => resizeSelected(1)} disabled={selectedIds.length === 0}>
            Longer
          </Button>
          <Button variant="ghost" onClick={deleteSelected} disabled={selectedIds.length === 0} title="Delete selected notes">
            Delete
          </Button>
        </div>
      </div>
      <div
        ref={gridRef}
        role="grid"
        aria-label="MIDI piano roll"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerMove={updateDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className="relative min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
      >
        <div className="relative" style={{ minWidth: Math.max(720, totalSteps * 12) }}>
          {pitches.map((pitch) => (
            <div key={pitch} role="row" className="flex h-[22px]">
              <div
                className={cn(
                  "sticky left-0 z-10 w-12 shrink-0 border-b border-r border-zinc-800 px-1 text-[10px] leading-[22px]",
                  isBlackKey(pitch) ? "bg-zinc-900 text-zinc-400" : "bg-zinc-100 text-zinc-900",
                )}
              >
                {midiName(pitch)}
              </div>
              <div className="relative flex flex-1">
                {Array.from({ length: totalSteps }, (_, step) => {
                  const focused = cursor.pitch === pitch && cursor.step === step;
                  return (
                    <button
                      key={step}
                      type="button"
                      role="gridcell"
                      aria-label={`${midiName(pitch)} step ${step + 1}${noteAt(pitch, step) ? " note" : ""}`}
                      onClick={(event) => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        setCursor({ pitch, step });
                        createOrSelect(pitch, step, event.shiftKey || event.ctrlKey || event.metaKey);
                      }}
                      className={cn(
                        "h-[22px] flex-1 border-b border-r",
                        step % 4 === 0 ? "border-zinc-700" : "border-zinc-800/70",
                        isBlackKey(pitch) ? "bg-[#12141a]" : "bg-[#16181f]",
                        focused && "ring-1 ring-inset ring-sky-400",
                      )}
                    />
                  );
                })}
              </div>
            </div>
          ))}
          {visibleNotes.map((note) => {
            const row = PIANO_HIGH - note.pitch;
            if (row < 0 || note.pitch < PIANO_LOW) return null;
            const selected = selectedIds.includes(note.id);
            const hovered = hoveredId === note.id;
            return (
              <div
                key={note.id}
                role="button"
                tabIndex={-1}
                aria-label={`${midiName(note.pitch)} note`}
                title={`${midiName(note.pitch)} · vel ${note.velocity}${
                  typeof note.confidence === "number" ? ` · conf ${note.confidence.toFixed(2)}` : ""
                }${note.uncertain ? " · uncertain" : ""} · drag to move, edges to resize`}
                onPointerDown={(event) => beginDrag(event, note, "move")}
                onPointerEnter={() => setHoveredId(note.id)}
                onPointerLeave={() => setHoveredId((current) => (current === note.id ? null : current))}
                className={cn(
                  "absolute z-20 h-[22px] min-w-2 cursor-grab touch-none rounded-sm border px-1 text-[10px] leading-[22px] text-zinc-950",
                  selected
                    ? "border-sky-200 bg-amber-200"
                    : note.uncertain
                      ? "border-rose-200 bg-rose-400"
                      : hovered
                        ? "border-amber-100 bg-amber-400"
                        : "border-amber-200/40 bg-amber-500",
                  draftNotes && selected && "cursor-grabbing ring-1 ring-sky-300",
                )}
                style={{
                  top: row * ROW_HEIGHT,
                  left: `calc(${LABEL_WIDTH}px + (100% - ${LABEL_WIDTH}px) * ${note.startStep / totalSteps})`,
                  width: `calc((100% - ${LABEL_WIDTH}px) * ${note.durationSteps / totalSteps})`,
                }}
              >
                <span
                  className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize"
                  onPointerDown={(event) => beginDrag(event, note, "resize-start")}
                />
                <span className="pointer-events-none truncate">{midiName(note.pitch)}</span>
                <span
                  className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize"
                  onPointerDown={(event) => beginDrag(event, note, "resize-end")}
                />
              </div>
            );
          })}
          <div
            className="pointer-events-none absolute inset-y-0 z-30 w-px bg-amber-300/80"
            style={{
              left: `calc(${LABEL_WIDTH}px + (100% - ${LABEL_WIDTH}px) * ${Math.min(playhead, totalSteps) / totalSteps})`,
            }}
          />
        </div>
      </div>
    </div>
  );
}
