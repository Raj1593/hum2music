"use client";

import { FormEvent, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/Button";

type Props = {
  open: boolean;
  busy: boolean;
  error: string | null;
  defaultTempo?: number;
  onClose: () => void;
  onCreate: (payload: { name: string; description?: string; tempo_bpm: number }) => Promise<void>;
};

export function CreateProjectModal({ open, busy, error, defaultTempo = 120, onClose, onCreate }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tempo, setTempo] = useState(defaultTempo);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    setTempo(defaultTempo);
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, defaultTempo]);

  if (!open) return null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await onCreate({
      name: name.trim(),
      description: description.trim() || undefined,
      tempo_bpm: tempo,
    });
    setName("");
    setDescription("");
    setTempo(defaultTempo);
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
          Create New Project
        </h2>
        <p className="mt-1 text-sm text-zinc-400">Stores a session in PostgreSQL, then opens the studio.</p>
        <label className="mt-4 block text-sm text-zinc-300">
          Name
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 outline-none focus:border-amber-500"
            placeholder="Midnight session"
          />
        </label>
        <label className="mt-3 block text-sm text-zinc-300">
          Description
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 outline-none focus:border-amber-500"
            rows={3}
          />
        </label>
        <label className="mt-3 block text-sm text-zinc-300">
          Tempo (BPM)
          <input
            type="number"
            min={40}
            max={240}
            value={tempo}
            onChange={(e) => setTempo(Number(e.target.value))}
            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 outline-none focus:border-amber-500"
          />
        </label>
        {error ? (
          <p className="mt-3 text-sm text-red-400" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create project"}
          </Button>
        </div>
      </form>
    </div>
  );
}
