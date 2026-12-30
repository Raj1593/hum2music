"use client";

import { FormEvent, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/Button";

type Props = {
  open: boolean;
  busy: boolean;
  error: string | null;
  defaultName: string;
  defaultTempo: number;
  existingNames: string[];
  onClose: () => void;
  onSave: (payload: { name: string; tempo_bpm: number }) => Promise<void>;
};

export function SaveProjectModal({
  open,
  busy,
  error,
  defaultName,
  defaultTempo,
  existingNames,
  onClose,
  onSave,
}: Props) {
  const [name, setName] = useState(defaultName);
  const [tempo, setTempo] = useState(defaultTempo);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    setName(defaultName);
    setTempo(defaultTempo);
  }, [open, defaultName, defaultTempo]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const trimmed = name.trim();
  const duplicate = existingNames.some((item) => item.toLowerCase() === trimmed.toLowerCase());

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!trimmed) {
      return;
    }
    if (duplicate) {
      const confirmed = window.confirm(
        `A project named "${trimmed}" already exists. Save As will create a separate project and will not overwrite the existing one. Continue?`,
      );
      if (!confirmed) return;
    }
    await onSave({ name: trimmed, tempo_bpm: tempo });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-zinc-700 bg-studio-panel p-5 shadow-2xl"
      >
        <h2 id={titleId} className="text-lg font-semibold">
          Save As
        </h2>
        <p className="mt-1 text-sm text-zinc-400">Creates a new project and copies this session, including recordings.</p>
        <label className="mt-4 block text-sm text-zinc-300">
          Name
          <input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 outline-none focus:border-amber-500"
            placeholder="Midnight session"
          />
        </label>
        <label className="mt-3 block text-sm text-zinc-300">
          Tempo (BPM)
          <input
            type="number"
            min={40}
            max={240}
            value={tempo}
            onChange={(event) => setTempo(Number(event.target.value))}
            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 outline-none focus:border-amber-500"
          />
        </label>
        {duplicate ? (
          <p className="mt-3 text-sm text-amber-300">That name is already used. Saving will create a new project.</p>
        ) : null}
        {error ? (
          <p className="mt-3 text-sm text-red-400" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !trimmed}>
            {busy ? "Saving…" : "Save as new project"}
          </Button>
        </div>
      </form>
    </div>
  );
}
