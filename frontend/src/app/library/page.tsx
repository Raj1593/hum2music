"use client";

import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import type { Instrument } from "@/lib/types";

export default function LibraryPage() {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listInstruments()
      .then(setInstruments)
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : "Failed to load catalog");
      });
  }, []);

  return (
    <div className="mx-auto max-w-5xl">
      <h2 className="text-3xl font-semibold tracking-tight">Instrument Library</h2>
      <p className="mt-2 text-sm text-zinc-400">
        Static catalog for future SoundFont mapping. This is not generated audio and not an AI model.
      </p>
      {error ? <p className="mt-4 text-sm text-red-400">{error}</p> : null}
      <ul className="mt-6 grid gap-3 md:grid-cols-2">
        {instruments.map((instrument) => (
          <li key={instrument.id} className="rounded-xl border border-zinc-800 bg-studio-panel p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-amber-400/80">{instrument.family}</p>
            <h3 className="mt-1 text-lg font-medium">{instrument.name}</h3>
            <p className="mt-2 text-sm text-zinc-400">{instrument.description}</p>
            <p className="mt-3 text-xs text-zinc-500">{instrument.synthesis}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
