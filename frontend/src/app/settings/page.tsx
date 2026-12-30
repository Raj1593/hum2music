"use client";

import { FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { ApiError, api } from "@/lib/api";
import { consumeRecoveryNotice } from "@/lib/build-version";
import { setLeaveGuard, setReloadBlocker, setWorkPreserver } from "@/lib/leave-guard";
import type { AppSettings } from "@/lib/types";

const LOCAL_KEY = "hum2music.audio-ui";
const DRAFT_KEY = "hum2music.settingsDraft";

type LocalAudioPrefs = {
  bufferSize: number;
  metronome: boolean;
  countInBars: number;
  inputId: string;
};

const DEFAULT_LOCAL: LocalAudioPrefs = {
  bufferSize: 512,
  metronome: true,
  countInBars: 1,
  inputId: "",
};

type SettingsForm = { settings: AppSettings; local: LocalAudioPrefs };

function formKey(settings: AppSettings, local: LocalAudioPrefs): string {
  return JSON.stringify([
    settings.processing_mode,
    settings.default_tempo_bpm,
    settings.sample_rate,
    local.bufferSize,
    local.metronome,
    local.countInBars,
    local.inputId,
  ]);
}

function takeDraft(): SettingsForm | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    window.sessionStorage.removeItem(DRAFT_KEY);
    const draft = JSON.parse(raw ?? "null") as SettingsForm | null;
    return draft?.settings && draft.local ? draft : null;
  } catch {
    return null;
  }
}

export default function SettingsPage() {
  const [baseline, setBaseline] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [local, setLocal] = useState<LocalAudioPrefs>(DEFAULT_LOCAL);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [inputId, setInputId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let stored = DEFAULT_LOCAL;
    try {
      const raw = window.localStorage.getItem(LOCAL_KEY);
      if (raw) {
        stored = { ...DEFAULT_LOCAL, ...(JSON.parse(raw) as LocalAudioPrefs) };
        setLocal(stored);
        setInputId(stored.inputId);
      }
    } catch {
      /* ignore malformed local prefs */
    }

    api
      .getSettings()
      .then((loaded) => {
        if (cancelled) return;
        setBaseline(formKey(loaded, stored));
        const draft = takeDraft();
        consumeRecoveryNotice();
        if (draft) {
          const prefs = { ...stored, ...draft.local };
          const values = { ...loaded, ...draft.settings };
          setSettings(values);
          setLocal(prefs);
          setInputId(prefs.inputId);
          setRestored(formKey(values, prefs) !== formKey(loaded, stored));
        } else {
          setSettings(loaded);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Failed to load settings");
      });

    if (navigator.mediaDevices?.enumerateDevices) {
      void navigator.mediaDevices.enumerateDevices().then((list) => {
        setDevices(list.filter((device) => device.kind === "audioinput"));
      });
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = Boolean(settings && baseline !== null && formKey(settings, { ...local, inputId }) !== baseline);

  useEffect(() => {
    setLeaveGuard(dirty);
    setReloadBlocker("saving", busy);
    setWorkPreserver(() => {
      if (!dirty || !settings) return true;
      try {
        const draft: SettingsForm = { settings, local: { ...local, inputId } };
        window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
        return true;
      } catch {
        return false;
      }
    });
    return () => {
      setLeaveGuard(false);
      setReloadBlocker("saving", false);
      setWorkPreserver(null);
    };
  }, [busy, dirty, inputId, local, settings]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      const next = await api.updateSettings(settings);
      setSettings(next);
      window.localStorage.setItem(LOCAL_KEY, JSON.stringify({ ...local, inputId }));
      setBaseline(formKey(next, { ...local, inputId }));
      setRestored(false);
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
    <div className="mx-auto max-w-3xl">
      <h2 className="text-3xl font-semibold tracking-tight">Audio Settings</h2>
      <p className="mt-2 text-sm text-zinc-400">
        Session defaults persist in PostgreSQL. Device and buffer choices stay in this browser until the audio engine lands.
      </p>

      {settings ? (
        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          {restored && dirty ? (
            <p className="text-sm text-emerald-400" role="status">
              Your unsaved settings were restored after the update.
            </p>
          ) : null}
          <Panel className="space-y-4 p-5">
            <h3 className="text-sm font-medium uppercase tracking-[0.18em] text-zinc-500">Project defaults</h3>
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
          </Panel>

          <Panel className="space-y-4 p-5">
            <h3 className="text-sm font-medium uppercase tracking-[0.18em] text-zinc-500">Browser audio</h3>
            <label className="block text-sm">
              Preferred input
              <select
                value={inputId}
                onChange={(e) => setInputId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
              >
                <option value="">System default</option>
                {devices.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `Input ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              Buffer size
              <select
                value={local.bufferSize}
                onChange={(e) => setLocal({ ...local, bufferSize: Number(e.target.value) })}
                className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
              >
                <option value={256}>256 samples</option>
                <option value={512}>512 samples</option>
                <option value={1024}>1024 samples</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={local.metronome}
                onChange={(e) => setLocal({ ...local, metronome: e.target.checked })}
              />
              Enable metronome (UI preference only)
            </label>
            <label className="block text-sm">
              Count-in bars
              <input
                type="number"
                min={0}
                max={4}
                value={local.countInBars}
                onChange={(e) => setLocal({ ...local, countInBars: Number(e.target.value) })}
                className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
              />
            </label>
          </Panel>

          {error ? (
            <p className="text-sm text-red-400" role="alert">
              {error}
            </p>
          ) : null}
          {saved ? <p className="text-sm text-emerald-400">Saved.</p> : null}
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save settings"}
          </Button>
        </form>
      ) : (
        <p className="mt-4 text-sm text-red-400">{error}</p>
      )}
    </div>
  );
}
