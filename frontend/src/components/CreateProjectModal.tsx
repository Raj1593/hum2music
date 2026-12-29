"use client";

import { FormEvent, useState } from "react";

type Props = {
  open: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onCreate: (payload: { name: string; description?: string; tempo_bpm: number }) => Promise<void>;
};

export function CreateProjectModal({ open, busy, error, onClose, onCreate }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tempo, setTempo] = useState(120);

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
    setTempo(120);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-zinc-700 bg-studio-panel p-5 shadow-2xl"
      >
        <h2 className="text-lg font-semibold">Create New Project</h2>
        <p className="mt-1 text-sm text-zinc-400">Stores a session in PostgreSQL. No audio processing yet.</p>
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
        {error ? <p className="mt-3 text-sm text-red-400">{error}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-zinc-400 hover:text-white">
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-60"
          >
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </div>
  );
}
