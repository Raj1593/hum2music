"use client";

import { ChangeEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { Waveform } from "@/components/ui/Waveform";
import { decodeWaveform, looksLikeAudio, pickRecorderMimeType, type WaveformPeaks } from "@/lib/audio";
import { setReloadBlocker } from "@/lib/leave-guard";
import { loadTakeAudio } from "@/lib/project-sync";
import type { TakeMeta } from "@/lib/session-store";

export type CapturedTake = {
  name: string;
  source: "microphone" | "upload";
  blob: Blob;
  duration: number;
  sampleRate: number;
  waveform: WaveformPeaks | null;
};

type LocalTake = CapturedTake & { url: string; id?: string; missing?: boolean };

type Props = {
  compact?: boolean;
  takes?: TakeMeta[];
  projectId?: string | null;
  onTake?: (take: CapturedTake) => void | Promise<void | string>;
  onExtractMelody?: (take: CapturedTake) => Promise<string>;
  onDeleteTake?: (takeId: string) => Promise<void>;
};

export function RecordDeck({ compact = false, takes, projectId, onTake, onExtractMelody, onDeleteTake }: Props) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [recording, setRecording] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [extractingKey, setExtractingKey] = useState<string | null>(null);
  const [extractMessage, setExtractMessage] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [localTakes, setLocalTakes] = useState<LocalTake[]>([]);
  const [restoredTakes, setRestoredTakes] = useState<LocalTake[]>([]);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);
  const localTakesRef = useRef<LocalTake[]>([]);
  const aliveRef = useRef(true);
  localTakesRef.current = localTakes;

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices.enumerateDevices().then((list) => {
      const inputs = list.filter((device) => device.kind === "audioinput");
      setDevices(inputs);
      if (inputs[0] && !deviceId) setDeviceId(inputs[0].deviceId);
    });
  }, [deviceId]);

  useEffect(() => {
    if (!takes?.length) {
      setRestoredTakes([]);
      return;
    }
    let cancelled = false;
    const urls: string[] = [];
    void Promise.all(
      takes.map(async (take) => {
        const blob = await loadTakeAudio(projectId, take).catch(() => null);
        if (!blob) {
          return {
            id: take.id,
            name: take.name,
            source: take.source,
            blob: new Blob(),
            duration: take.duration,
            sampleRate: take.sampleRate,
            waveform: null,
            url: "",
            missing: true,
          } satisfies LocalTake;
        }
        const url = URL.createObjectURL(blob);
        urls.push(url);
        let waveform: WaveformPeaks | null = null;
        try {
          waveform = await decodeWaveform(await blob.arrayBuffer());
        } catch {
          waveform = null;
        }
        return {
          id: take.id,
          name: take.name,
          source: take.source,
          blob,
          duration: take.duration,
          sampleRate: take.sampleRate,
          waveform,
          url,
        } satisfies LocalTake;
      }),
    ).then((items) => {
      if (!cancelled) setRestoredTakes(items);
    });
    return () => {
      cancelled = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [takes, projectId]);

  useEffect(() => {
    setReloadBlocker("recording", recording || extractingKey !== null);
    return () => setReloadBlocker("recording", false);
  }, [recording, extractingKey]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (mediaRef.current && mediaRef.current.state !== "inactive") {
        try {
          mediaRef.current.stop();
        } catch {
          /* recorder already stopped */
        }
      }
      stopMeter();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      localTakesRef.current.forEach((take) => URL.revokeObjectURL(take.url));
    };
  }, []);

  function stopMeter() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    void audioContextRef.current?.close();
    audioContextRef.current = null;
  }

  function startMeter(stream: MediaStream) {
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    audioContextRef.current = context;
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const value of data) {
        const centered = (value - 128) / 128;
        sum += centered * centered;
      }
      setLevel(Math.min(1, Math.sqrt(sum / data.length) * 3));
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  }

  async function startRecording() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser does not support microphone capture.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });
      streamRef.current = stream;
      startMeter(stream);
      const mimeType = pickRecorderMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        stopMeter();
        if (!aliveRef.current) return;
        setLevel(0);
        void finalizeTake("microphone-take.webm", new Blob(chunksRef.current, { type: recorder.mimeType }), "microphone");
      };
      mediaRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Microphone permission was denied.");
    }
  }

  function stopRecording() {
    const recorder = mediaRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      stopMeter();
      setLevel(0);
    }
    setRecording(false);
  }

  async function finalizeTake(name: string, blob: Blob, source: CapturedTake["source"]) {
    let waveform: WaveformPeaks | null = null;
    try {
      waveform = await decodeWaveform(await blob.arrayBuffer());
    } catch {
      waveform = null;
      // The server would refuse this file and every later save of the project would fail.
      if (source === "upload" && !looksLikeAudio(await blob.slice(0, 12).arrayBuffer())) {
        if (aliveRef.current) setError(`"${name}" is not a supported audio file.`);
        return;
      }
    }
    const captured: CapturedTake = {
      name,
      source,
      blob,
      duration: waveform?.duration ?? 0,
      sampleRate: waveform?.sampleRate ?? 0,
      waveform,
    };
    if (!aliveRef.current) return;
    let takeId: string | undefined;
    if (onTake) {
      setReloadBlocker("recording", true);
      try {
        const createdId = await onTake(captured);
        if (typeof createdId === "string") takeId = createdId;
      } catch (err) {
        setError(err instanceof Error ? err.message : "The recording could not be stored.");
        return;
      } finally {
        setReloadBlocker("recording", false);
      }
    }
    const url = URL.createObjectURL(blob);
    setLocalTakes((current) => [{ ...captured, url, id: takeId }, ...current]);
  }

  async function onUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    await finalizeTake(file.name, file, "upload");
  }

  const listed: Array<LocalTake | TakeMeta> = takes?.length
    ? takes.map((meta) => {
        return (
          localTakes.find((take) => take.id === meta.id) ??
          restoredTakes.find((take) => take.id === meta.id) ??
          meta
        );
      })
    : localTakes;

  function takeIdFor(take: LocalTake | TakeMeta): string | undefined {
    if ("id" in take && take.id) return take.id;
    return undefined;
  }

  async function deleteListedTake(take: LocalTake | TakeMeta) {
    const takeId = takeIdFor(take);
    if (!takeId || !onDeleteTake) {
      setError("This recording could not be identified for deletion.");
      return;
    }
    const confirmed = window.confirm(`Delete recording "${take.name}"? This cannot be undone.`);
    if (!confirmed) return;
    setError(null);
    setDeletingId(takeId);
    try {
      await onDeleteTake(takeId);
      setLocalTakes((current) => current.filter((item) => takeIdFor(item) !== takeId && item.id !== takeId));
      setRestoredTakes((current) => current.filter((item) => item.id !== takeId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The recording could not be deleted.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className={compact ? "space-y-3 p-3" : "mx-auto max-w-5xl space-y-5"}>
      {!compact ? (
        <div>
          <h2 className="text-3xl font-semibold tracking-tight">Record & import</h2>
          <p className="mt-2 max-w-2xl text-sm text-zinc-400">
            Capture a hum or vocal from the microphone, or import an audio file. Preview the take, then extract the
            melody. The original recording stays on Vocal / Hum; extracted MIDI is written to Lead.
          </p>
        </div>
      ) : (
        <p className="text-xs text-zinc-500">
          New takes land on Vocal / Hum. Extract Melody writes detected notes to the Lead MIDI track.
        </p>
      )}

      <Panel className="p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end">
          <label className="block flex-1 text-sm text-zinc-300">
            Input device
            <select
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2"
            >
              {devices.length === 0 ? <option value="">Default microphone</option> : null}
              {devices.map((device, index) => (
                <option key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `Microphone ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2">
            {recording ? (
              <Button variant="danger" onClick={stopRecording} aria-pressed="true">
                Stop recording
              </Button>
            ) : (
              <Button variant="danger" onClick={() => void startRecording()}>
                Record
              </Button>
            )}
            <label className="inline-flex cursor-pointer items-center rounded-md border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-800">
              Upload audio
              <input type="file" accept="audio/*" className="sr-only" onChange={(event) => void onUpload(event)} />
            </label>
          </div>
        </div>
        <div className="mt-4">
          <div className="mb-1 flex justify-between text-[11px] uppercase tracking-wide text-zinc-500">
            <span>Input level</span>
            <span>{Math.round(level * 100)}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-800" aria-hidden>
            <div className="h-full bg-emerald-400 transition-[width]" style={{ width: `${level * 100}%` }} />
          </div>
        </div>
        {error ? <p className="mt-3 text-sm text-red-400">{error}</p> : null}
        {extractMessage ? <p className="mt-3 text-sm text-emerald-300">{extractMessage}</p> : null}
      </Panel>

      <section aria-label="Session takes">
        <h3 className="text-sm font-medium uppercase tracking-[0.18em] text-zinc-500">Takes</h3>
        {listed.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-zinc-800 p-6 text-sm text-zinc-500">
            No takes yet. Record from the microphone or upload a WAV, MP3, or WebM file.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {listed.map((take) => {
              const playable = "url" in take && Boolean(take.url) && !("missing" in take && take.missing);
              const takeKey = ("id" in take && take.id) || ("url" in take && take.url) || take.name;
              const extracting = extractingKey === takeKey;
              return (
                <li key={takeKey}>
                  <Panel className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-medium">{take.name}</p>
                        <p className="text-xs text-zinc-500">
                          {take.source === "microphone" ? "Microphone capture" : "Imported file"}
                          {"duration" in take && take.duration
                            ? ` · ${take.duration.toFixed(2)}s`
                            : ""}
                          {playable && take.waveform ? ` · ${take.waveform.sampleRate} Hz` : ""}
                          {"missing" in take && take.missing ? " · Audio file missing from storage" : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {playable ? <audio controls src={take.url} className="h-8 max-w-full" /> : null}
                        {playable ? (
                          <a
                            href={take.url}
                            download={take.name}
                            aria-label={`Download ${take.name}`}
                            className="rounded-md border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-800"
                          >
                            Download
                          </a>
                        ) : null}
                        {playable && onExtractMelody ? (
                          <Button
                            variant="primary"
                            disabled={extracting}
                            onClick={() => {
                              setError(null);
                              setExtractMessage(null);
                              setExtractingKey(takeKey);
                              void onExtractMelody(take)
                                .then((message) => {
                                  if (aliveRef.current) setExtractMessage(message);
                                })
                                .catch((err: unknown) => {
                                  if (!aliveRef.current) return;
                                  setError(err instanceof Error ? err.message : "Melody extraction failed.");
                                })
                                .finally(() => {
                                  if (aliveRef.current) setExtractingKey(null);
                                });
                            }}
                          >
                            {extracting ? "Extracting melody…" : "Extract Melody"}
                          </Button>
                        ) : null}
                        {onDeleteTake ? (
                          <Button
                            variant="danger"
                            disabled={deletingId === takeIdFor(take)}
                            title={`Delete ${take.name}`}
                            onClick={() => void deleteListedTake(take)}
                          >
                            {deletingId === takeIdFor(take) ? "Deleting…" : "Delete"}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {playable && take.waveform ? (
                      <div className="mt-3">
                        <Waveform peaks={take.waveform.peaks} label={`Waveform for ${take.name}`} />
                      </div>
                    ) : null}
                  </Panel>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
