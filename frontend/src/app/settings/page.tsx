"use client";

import { FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import type { AppSettings } from "@/lib/types";

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .getSettings()
      .then(setSettings)
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : "Failed to load settings");
      });
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      const next = await api.updateSettings(settings);
      setSettings(next);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  if (!settings && !error) {
    return <p className="text-sm text-zinc-400">Loading settings…</p>;
  }

  return (
    <div className="mx-auto max-w-xl">
      <h2 className="text-3xl font-semibold tracking-tight">Settings</h2>
      <p className="mt-2 text-sm text-zinc-400">
        Processing mode is stored locally in PostgreSQL. Cloud mode does not call paid providers in Phase 1.
      </p>
      {settings ? (
        <form onSubmit={onSubmit} className="mt-6 space-y-4 rounded-2xl border border-zinc-800 bg-studio-panel p-5">
          <label className="block text-sm">
            Processing mode
            <select
              value={settings.processing_mode}
              onChange={(e) =>
                setSettings({ ...settings, processing_mode: e.target.value as AppSettings["processing_mode"] })
              }
              className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
            >
              <option value="local">Local</option>
              <option value="cloud">Cloud (not connected)</option>
              <option value="hybrid">Hybrid</option>
            </select>
          </label>
          <label className="block text-sm">
            Default tempo (BPM)
            <input
              type="number"
              min={40}
              max={240}
              value={settings.default_tempo_bpm}
              onChange={(e) => setSettings({ ...settings, default_tempo_bpm: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
            />
          </label>
          <label className="block text-sm">
            Sample rate
            <select
              value={settings.sample_rate}
              onChange={(e) => setSettings({ ...settings, sample_rate: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
            >
              <option value={44100}>44100 Hz</option>
              <option value={48000}>48000 Hz</option>
            </select>
          </label>
          {error ? <p className="text-sm text-red-400">{error}</p> : null}
          {saved ? <p className="text-sm text-emerald-400">Saved.</p> : null}
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-60"
          >
            {busy ? "Saving…" : "Save settings"}
          </button>
        </form>
      ) : (
        <p className="mt-4 text-sm text-red-400">{error}</p>
      )}
    </div>
  );
}
