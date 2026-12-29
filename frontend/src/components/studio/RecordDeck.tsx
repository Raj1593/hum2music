"use client";

import { ChangeEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { Waveform } from "@/components/ui/Waveform";
import { decodeWaveform, pickRecorderMimeType, type WaveformPeaks } from "@/lib/audio";

type Take = {
  name: string;
  url: string;
  source: "microphone" | "upload";
  waveform: WaveformPeaks | null;
};

export function RecordDeck({ compact = false }: { compact?: boolean }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [recording, setRecording] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [takes, setTakes] = useState<Take[]>([]);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices.enumerateDevices().then((list) => {
      const inputs = list.filter((device) => device.kind === "audioinput");
      setDevices(inputs);
      if (inputs[0] && !deviceId) setDeviceId(inputs[0].deviceId);
    });
  }, [deviceId]);

  const takesRef = useRef<Take[]>([]);
  takesRef.current = takes;

  useEffect(() => {
    return () => {
      stopMeter();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      takesRef.current.forEach((take) => URL.revokeObjectURL(take.url));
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
        void finalizeTake("microphone-take.webm", new Blob(chunksRef.current, { type: recorder.mimeType }), "microphone");
        stream.getTracks().forEach((track) => track.stop());
        stopMeter();
        setLevel(0);
      };
      mediaRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Microphone permission was denied.");
    }
  }

  function stopRecording() {
    mediaRef.current?.stop();
    setRecording(false);
  }

  async function finalizeTake(name: string, blob: Blob, source: Take["source"]) {
    const url = URL.createObjectURL(blob);
    let waveform: WaveformPeaks | null = null;
    try {
      waveform = await decodeWaveform(await blob.arrayBuffer());
    } catch {
      waveform = null;
    }
    setTakes((current) => [{ name, url, source, waveform }, ...current]);
  }

  async function onUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    await finalizeTake(file.name, file, "upload");
  }

  return (
    <div className={compact ? "space-y-3 p-3" : "mx-auto max-w-5xl space-y-5"}>
      {!compact ? (
        <div>
          <h2 className="text-3xl font-semibold tracking-tight">Record & import</h2>
          <p className="mt-2 max-w-2xl text-sm text-zinc-400">
            Capture a hum or vocal from the microphone, or import an audio file. Takes stay in this browser session.
            Pitch conversion is not available in Phase 2.
          </p>
        </div>
      ) : null}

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
      </Panel>

      <section aria-label="Session takes">
        <h3 className="text-sm font-medium uppercase tracking-[0.18em] text-zinc-500">Takes</h3>
        {takes.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-zinc-800 p-6 text-sm text-zinc-500">
            No takes yet. Record from the microphone or upload a WAV, MP3, or WebM file.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {takes.map((take) => (
              <li key={take.url}>
                <Panel className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">{take.name}</p>
                      <p className="text-xs text-zinc-500">
                        {take.source === "microphone" ? "Microphone capture" : "Imported file"}
                        {take.waveform ? ` · ${take.waveform.duration.toFixed(2)}s · ${take.waveform.sampleRate} Hz` : ""}
                      </p>
                    </div>
                    <audio controls src={take.url} className="h-8 max-w-full" />
                  </div>
                  {take.waveform ? (
                    <div className="mt-3">
                      <Waveform peaks={take.waveform.peaks} label={`Waveform for ${take.name}`} />
                    </div>
                  ) : (
                    <p className="mt-3 text-xs text-zinc-500">Waveform preview is unavailable for this file.</p>
                  )}
                </Panel>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
