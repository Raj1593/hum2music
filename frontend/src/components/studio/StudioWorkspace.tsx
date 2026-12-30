"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MelodyAssistant } from "@/components/studio/MelodyAssistant";
import { PianoRoll } from "@/components/studio/PianoRoll";
import { RecordDeck, type CapturedTake } from "@/components/studio/RecordDeck";
import { Timeline } from "@/components/studio/Timeline";
import { TrackList } from "@/components/studio/TrackList";
import { TransportBar, type SaveStatus } from "@/components/studio/TransportBar";
import { SaveProjectModal } from "@/components/SaveProjectModal";
import { ApiError, api } from "@/lib/api";
import { blobToWavBlob } from "@/lib/audio";
import { studioEngine, type EngineTake } from "@/lib/engine";
import { LEAVE_WARNING, setLeaveGuard } from "@/lib/leave-guard";
import {
  applyExtractedMelody,
  attachTakeToSession,
  clearPendingInstrument,
  cloneSessionTakes,
  deleteTakeFromSession,
  DEFAULT_TUNING,
  emptySession,
  extractedNotesToMidi,
  leadMidiTrack,
  loadSession,
  loadTakeBlob,
  readActiveProjectId,
  readPendingInstrument,
  normalizeSession,
  saveSession,
  sessionFingerprint,
  sessionFromProject,
  tracksForProjectSave,
  writeActiveProjectId,
  type StudioSession,
  type TakeMeta,
} from "@/lib/session-store";
import { STEPS_PER_BEAT, TOTAL_STEPS, isAudioTrack, type MidiNote, type StudioClip, type StudioTrack } from "@/lib/studio";
import type { Instrument, Project, TuningOptions } from "@/lib/types";

type Dock = "piano" | "record" | "melody";

const AUTOSAVE_MS = 2000;
const PROJECT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isProjectId(value: string | null | undefined): value is string {
  return Boolean(value && PROJECT_ID_PATTERN.test(value));
}

type Props = {
  projectId?: string;
};

export function StudioWorkspace({ projectId }: Props) {
  const router = useRouter();
  const [project, setProject] = useState<Project | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [session, setSession] = useState<StudioSession>(() => emptySession(projectId ?? null));
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [dock, setDock] = useState<Dock>("piano");
  const [engineError, setEngineError] = useState<string | null>(null);
  const [extractStatus, setExtractStatus] = useState<string | null>(null);
  const [tuningBusy, setTuningBusy] = useState(false);
  const [pianoStatus, setPianoStatus] = useState("Loading piano samples…");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsBusy, setSaveAsBusy] = useState(false);
  const [saveAsError, setSaveAsError] = useState<string | null>(null);
  const [existingNames, setExistingNames] = useState<string[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const sessionRef = useRef(session);
  const restartingRef = useRef(false);
  const playGenRef = useRef(0);
  const transportRef = useRef<"stopped" | "playing" | "paused">("stopped");
  const trackScrollRef = useRef<HTMLUListElement>(null);
  const laneScrollRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef(false);
  const hydratingRef = useRef(true);
  const lastSavedAtRef = useRef<string | null>(null);
  const localPersistOkRef = useRef(true);
  const saveInFlightRef = useRef(false);
  const saveAsInFlightRef = useRef(false);
  const pendingSaveAsIdRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const projectRef = useRef<Project | null>(null);
  sessionRef.current = session;
  projectRef.current = project;

  const persist = useCallback((next: StudioSession, options?: { dirty?: boolean }) => {
    const normalized = normalizeSession(next);
    sessionRef.current = normalized;
    setSession(normalized);
    localPersistOkRef.current = saveSession(normalized);
    if (options?.dirty !== false && !hydratingRef.current) {
      setSaveStatus("unsaved");
      setSaveNotice(null);
      setSaveError(localPersistOkRef.current ? null : "Local recovery copy could not be written.");
      setConflict(false);
    }
    return localPersistOkRef.current;
  }, []);

  const loadTakeBuffers = useCallback(async (takes: TakeMeta[]) => {
    const results = await Promise.allSettled(
      takes.map(async (take) => {
        const blob = await loadTakeBlob(take.id);
        if (!blob) {
          throw new Error(`Missing audio for ${take.name}`);
        }
        const buffer = await studioEngine.decode(await blob.arrayBuffer());
        buffersRef.current.set(take.id, buffer);
      }),
    );
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed > 0) {
      setEngineError(
        `${failed} saved take${failed === 1 ? "" : "s"} could not be decoded. Other recordings remain available.`,
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    hydratingRef.current = true;
    setHydrated(false);
    setPlayhead(0);
    setPlaying(false);
    transportRef.current = "stopped";
    studioEngine.stop();

    async function hydrate() {
      writeActiveProjectId(projectId ?? null);
      let next = loadSession(projectId ?? null) ?? emptySession(projectId ?? null);
      let nextStatus: SaveStatus = projectId ? "saved" : loadSession(null) ? "unsaved" : "saved";

      if (projectId) {
        try {
          const remote = await api.getProject(projectId);
          if (cancelled) return;
          setProject(remote);
          lastSavedAtRef.current = remote.updated_at;
          const backendSession = sessionFromProject(projectId, remote.session ?? null, remote.tempo_bpm);
          const local = loadSession(projectId);
          if (backendSession && local && sessionFingerprint(local) !== sessionFingerprint(backendSession)) {
            next = { ...local, projectId };
            nextStatus = "unsaved";
          } else if (backendSession) {
            next = backendSession;
            nextStatus = "saved";
          } else if (local) {
            next = { ...local, projectId, tempoBpm: local.tempoBpm || remote.tempo_bpm };
            nextStatus = "unsaved";
          } else {
            next = emptySession(projectId, remote.tempo_bpm);
            nextStatus = "unsaved";
          }
          setLoadError(null);
        } catch (error: unknown) {
          if (cancelled) return;
          setLoadError(error instanceof ApiError ? error.message : "Could not load project");
          nextStatus = "failed";
          setSaveError(error instanceof ApiError ? error.message : "Could not load project");
        }
      } else {
        setProject(null);
        lastSavedAtRef.current = null;
      }

      const pending = readPendingInstrument();
      if (pending) {
        next = {
          ...next,
          tracks: next.tracks.map((track) =>
            track.id === next.selectedTrackId && !isAudioTrack(track) ? { ...track, instrumentId: pending } : track,
          ),
        };
        clearPendingInstrument();
        nextStatus = "unsaved";
      }

      if (cancelled) return;
      persist({ ...next, projectId: projectId ?? null }, { dirty: false });
      setSaveStatus(nextStatus);
      setConflict(false);
      if (nextStatus !== "failed") setSaveError(null);
      hydratingRef.current = false;
      setHydrated(true);
    }

    void hydrate();

    return () => {
      cancelled = true;
      playGenRef.current += 1;
      transportRef.current = "stopped";
      studioEngine.stop();
    };
  }, [persist, projectId]);

  useEffect(() => {
    if (!hydrated) return;
    buffersRef.current = new Map();
    void loadTakeBuffers(sessionRef.current.takes);
  }, [hydrated, loadTakeBuffers, projectId]);

  useEffect(() => {
    api.listInstruments().then(setInstruments).catch(() => setInstruments([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPianoStatus("Loading piano samples…");
    const progressTimer = window.setInterval(() => {
      if (!cancelled) setPianoStatus(studioEngine.pianoProgressLabel());
    }, 120);
    void studioEngine
      .preloadPiano()
      .then(() => {
        if (!cancelled) setPianoStatus(studioEngine.pianoProgressLabel());
      })
      .catch(() => {
        if (!cancelled) setPianoStatus("Piano samples unavailable. Using fallback synth.");
      })
      .finally(() => {
        window.clearInterval(progressTimer);
      });
    return () => {
      cancelled = true;
      window.clearInterval(progressTimer);
    };
  }, []);

  useEffect(() => {
    studioEngine.setMasterVolume(session.masterVolume);
  }, [session.masterVolume]);

  useEffect(() => {
    studioEngine.applyMix(session.tracks);
  }, [session.tracks]);

  const resolveCurrentProjectId = useCallback((): string | null => {
    if (isProjectId(projectId)) return projectId;
    if (isProjectId(sessionRef.current.projectId)) return sessionRef.current.projectId;
    const active = readActiveProjectId();
    return isProjectId(active) ? active : null;
  }, [projectId]);

  const clearSaveErrors = useCallback(() => {
    setSaveError(null);
    setSaveAsError(null);
    setConflict(false);
  }, []);

  const saveCurrentProject = useCallback(async () => {
    const current = sessionRef.current;
    const currentProjectId = resolveCurrentProjectId();
    if (!currentProjectId) {
      void openSaveAs();
      return;
    }
    if (saveInFlightRef.current) return;
    if (current.projectId && current.projectId !== currentProjectId) {
      setSaveStatus("failed");
      setSaveNotice(null);
      setSaveError("This session belongs to a different project. Use Save As to avoid overwriting another project.");
      setConflict(true);
      return;
    }
    saveInFlightRef.current = true;
    setSaveStatus("saving");
    setSaveNotice(null);
    setSaveError(null);
    const payload = {
      name: projectRef.current?.name,
      tempo_bpm: current.tempoBpm,
      tracks: tracksForProjectSave(current),
      session: { ...current, projectId: currentProjectId } as unknown as Record<string, unknown>,
      expected_updated_at: lastSavedAtRef.current ?? projectRef.current?.updated_at,
    };
    try {
      const saved = await api.saveProject(currentProjectId, payload);
      lastSavedAtRef.current = saved.updated_at;
      setProject(saved);
      persist({ ...sessionRef.current, projectId: currentProjectId }, { dirty: false });
      writeActiveProjectId(currentProjectId);
      setSaveStatus("saved");
      clearSaveErrors();
      setSaveNotice("Project saved successfully");
      if (!projectId) {
        router.replace(`/studio?project=${currentProjectId}`);
      }
    } catch (error) {
      const message = error instanceof ApiError ? error.message : "Save failed. Check the API and retry.";
      setSaveStatus("failed");
      setSaveNotice(null);
      setSaveError(message);
      setConflict(error instanceof ApiError && error.status === 409);
    } finally {
      saveInFlightRef.current = false;
    }
  }, [clearSaveErrors, persist, projectId, resolveCurrentProjectId, router]);

  const reloadSavedProject = useCallback(async () => {
    const currentProjectId = resolveCurrentProjectId();
    if (!currentProjectId) return;
    try {
      const remote = await api.getProject(currentProjectId);
      const backendSession = sessionFromProject(currentProjectId, remote.session ?? null, remote.tempo_bpm);
      lastSavedAtRef.current = remote.updated_at;
      setProject(remote);
      persist(backendSession ?? emptySession(currentProjectId, remote.tempo_bpm), { dirty: false });
      setSaveStatus(backendSession ? "saved" : "unsaved");
      clearSaveErrors();
      setSaveNotice(null);
      setLoadError(null);
      buffersRef.current = new Map();
      await loadTakeBuffers((backendSession ?? sessionRef.current).takes);
    } catch (error) {
      setSaveError(error instanceof ApiError ? error.message : "Could not reload the saved project.");
    }
  }, [clearSaveErrors, loadTakeBuffers, persist, resolveCurrentProjectId]);

  useEffect(() => {
    if (!hydrated || !resolveCurrentProjectId() || saveStatus !== "unsaved") return;
    const timer = window.setTimeout(() => {
      void saveCurrentProject();
    }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [hydrated, resolveCurrentProjectId, saveCurrentProject, saveStatus, session]);

  useEffect(() => {
    if (!saveNotice) return;
    const timer = window.setTimeout(() => setSaveNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [saveNotice]);

  useEffect(() => {
    const dirty = saveStatus === "unsaved" || saveStatus === "saving" || saveStatus === "failed" || !localPersistOkRef.current;
    dirtyRef.current = dirty;
    setLeaveGuard(dirty);
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = LEAVE_WARNING;
    }
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveCurrentProject();
      }
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      setLeaveGuard(false);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [saveCurrentProject, saveStatus]);

  async function openSaveAs() {
    setSaveAsError(null);
    try {
      const projects = await api.listProjects();
      setExistingNames(projects.map((item) => item.name));
    } catch {
      setExistingNames([]);
    }
    setSaveAsOpen(true);
  }

  async function handleSaveAs(payload: { name: string; tempo_bpm: number }) {
    if (saveAsInFlightRef.current) return;
    saveAsInFlightRef.current = true;
    setSaveAsBusy(true);
    setSaveAsError(null);
    try {
      const current = { ...sessionRef.current, tempoBpm: payload.tempo_bpm };
      let targetId = pendingSaveAsIdRef.current;
      if (!targetId) {
        const created = await api.createProject({
          name: payload.name,
          tempo_bpm: payload.tempo_bpm,
        });
        targetId = created.id;
        pendingSaveAsIdRef.current = created.id;
      }
      const cloned = await cloneSessionTakes(current, targetId);
      const saved = await api.saveProject(targetId, {
        name: payload.name,
        tempo_bpm: payload.tempo_bpm,
        tracks: tracksForProjectSave(cloned),
        session: cloned as unknown as Record<string, unknown>,
      });
      pendingSaveAsIdRef.current = null;
      saveSession(cloned);
      writeActiveProjectId(saved.id);
      persist(cloned, { dirty: false });
      setProject(saved);
      lastSavedAtRef.current = saved.updated_at;
      setSaveStatus("saved");
      clearSaveErrors();
      setSaveNotice("Project saved successfully");
      setSaveAsOpen(false);
      dirtyRef.current = false;
      setLeaveGuard(false);
      router.replace(`/studio?project=${saved.id}`);
    } catch (error) {
      setSaveAsError(error instanceof ApiError ? error.message : error instanceof Error ? error.message : "Save As failed.");
    } finally {
      saveAsInFlightRef.current = false;
      setSaveAsBusy(false);
    }
  }

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const nextHead = studioEngine.currentPlayhead();
      if (nextHead >= TOTAL_STEPS) {
        if (sessionRef.current.looping) {
          if (!restartingRef.current) {
            restartingRef.current = true;
            void startPlayback(0).finally(() => {
              restartingRef.current = false;
            });
          }
          frame = window.requestAnimationFrame(tick);
          return;
        }
        playGenRef.current += 1;
        transportRef.current = "stopped";
        studioEngine.stop();
        setPlaying(false);
        setPlayhead(TOTAL_STEPS);
        return;
      }
      setPlayhead(nextHead);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
    // playhead is read only to detect loop wrap
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const engineTakes = useCallback((): EngineTake[] => {
    const audioTrackIds = new Set(sessionRef.current.tracks.filter((track) => isAudioTrack(track)).map((track) => track.id));
    return sessionRef.current.takes.flatMap((take) => {
      const buffer = buffersRef.current.get(take.id);
      if (!buffer || !audioTrackIds.has(take.trackId)) return [];
      return [{ id: take.id, trackId: take.trackId, startStep: take.startStep, buffer }];
    });
  }, []);

  async function startPlayback(fromStep: number) {
    const gen = ++playGenRef.current;
    transportRef.current = "playing";
    try {
      setEngineError(null);
      await studioEngine.play({
        tempoBpm: sessionRef.current.tempoBpm,
        playhead: fromStep,
        looping: sessionRef.current.looping,
        tracks: sessionRef.current.tracks,
        notesByTrack: sessionRef.current.notesByTrack,
        takes: engineTakes(),
      });
      if (gen !== playGenRef.current) {
        if (transportRef.current !== "playing") studioEngine.stop();
        return;
      }
      setPlayhead(fromStep);
      setPlaying(true);
    } catch (error) {
      if (gen !== playGenRef.current) return;
      transportRef.current = "stopped";
      setEngineError(error instanceof Error ? error.message : "Playback failed");
      setPlaying(false);
    }
  }

  async function handlePlayToggle() {
    if (playing) {
      playGenRef.current += 1;
      transportRef.current = "paused";
      const pausedAt = studioEngine.pause();
      setPlaying(false);
      setPlayhead(pausedAt);
      return;
    }
    await startPlayback(playhead >= TOTAL_STEPS ? 0 : playhead);
  }

  function handleStop() {
    playGenRef.current += 1;
    transportRef.current = "stopped";
    studioEngine.stop();
    setPlaying(false);
    setPlayhead(0);
  }

  function syncArrangementScroll(source: HTMLElement, target: HTMLElement | null) {
    if (!target || syncingScrollRef.current) return;
    syncingScrollRef.current = true;
    target.scrollTop = source.scrollTop;
    syncingScrollRef.current = false;
  }

  function updateTracks(updater: (tracks: StudioTrack[]) => StudioTrack[]) {
    persist({ ...session, tracks: updater(session.tracks) });
  }

  function updateNotes(notes: MidiNote[]) {
    const selected = session.tracks.find((track) => track.id === session.selectedTrackId);
    if (!selected || isAudioTrack(selected)) return;
    persist({
      ...session,
      notesByTrack: { ...session.notesByTrack, [session.selectedTrackId]: notes },
    });
  }

  async function handleTake(captured: CapturedTake) {
    const next = await attachTakeToSession(sessionRef.current, captured, playhead);
    const created = next.takes[0];
    persist(next);
    if (!created) return;
    try {
      const buffer = await studioEngine.decode(await captured.blob.arrayBuffer());
      buffersRef.current.set(created.id, buffer);
    } catch {
      setEngineError("The new take was saved, but it could not be decoded for playback.");
    }
    return created.id;
  }

  async function handleDeleteTake(takeId: string) {
    const current = sessionRef.current;
    if (!current.takes.some((take) => take.id === takeId)) {
      throw new Error("That recording is no longer in this session.");
    }
    const next = await deleteTakeFromSession(current, takeId);
    buffersRef.current.delete(takeId);
    persist(next);
    if (next.takes.length !== current.takes.length - 1) {
      throw new Error("The recording metadata could not be updated.");
    }
  }

  async function handleExtractMelody(captured: CapturedTake): Promise<string> {
    const current = sessionRef.current;
    const lead = leadMidiTrack(current);
    if (!lead) {
      throw new Error("No Lead MIDI track is available for extracted notes.");
    }

    let wav: Blob;
    try {
      wav = (await blobToWavBlob(captured.blob)).wav;
    } catch {
      throw new Error("This take could not be decoded for melody extraction. Try a WAV file.");
    }

    const referenceHz = current.melody?.tuning.reference_hz ?? 440;
    const result = await api.extractMidi(wav, "hum.wav", referenceHz);
    if (result.status !== "completed") {
      throw new Error("Melody extraction did not complete.");
    }
    if (result.notes.length === 0) {
      throw new Error("No pitched notes were detected in this take. Try a clearer hum with less silence.");
    }

    const takeId = current.takes.find((take) => take.name === captured.name)?.id ?? current.takes[0]?.id ?? null;
    const melodyState = {
      takeId,
      originalNotes: result.notes,
      correctedNotes: null,
      analysis: result.analysis ?? null,
      key: null,
      tuning: { ...DEFAULT_TUNING, ...(current.melody?.tuning ?? {}), tempo_bpm: current.tempoBpm, reference_hz: referenceHz },
      applied: "original" as const,
    };

    const existing = current.notesByTrack[lead.id] ?? [];
    if (existing.length > 0) {
      const confirmed = window.confirm(
        `Lead already has ${existing.length} MIDI note${existing.length === 1 ? "" : "s"}. Replace them with the extracted melody?`,
      );
      if (!confirmed) {
        persist({ ...sessionRef.current, melody: { ...melodyState, applied: null } });
        setDock("melody");
        return "Extraction finished. Existing Lead notes were kept. Open Melody to compare or apply notes.";
      }
    }

    const midiNotes = extractedNotesToMidi(result.notes, current.tempoBpm);
    if (midiNotes.length === 0) {
      throw new Error("Detected notes fell outside the current 4-bar arrangement.");
    }

    persist({ ...applyExtractedMelody(sessionRef.current, midiNotes), melody: melodyState });
    setDock("melody");
    const names = result.notes.slice(0, 6).map((note) => note.name).join(", ");
    const confidence =
      result.analysis?.average_pitch_confidence == null
        ? ""
        : ` Mean pitch confidence ${result.analysis.average_pitch_confidence.toFixed(2)}.`;
    const message = `Wrote ${midiNotes.length} original note${midiNotes.length === 1 ? "" : "s"} to Lead (${names}${result.notes.length > 6 ? ", …" : ""}).${confidence} Original audio remains on Vocal / Hum.`;
    setExtractStatus(message);
    return message;
  }

  async function handleTuneMelody(options: TuningOptions) {
    const current = sessionRef.current;
    if (!current.melody?.originalNotes.length) return;
    setTuningBusy(true);
    try {
      const tuned = await api.tuneMelody(current.melody.originalNotes, options);
      persist({
        ...current,
        melody: {
          ...current.melody,
          correctedNotes: tuned.corrected_notes,
          key: tuned.key,
          tuning: options,
        },
      });
    } catch (error) {
      setEngineError(error instanceof Error ? error.message : "Melody correction failed.");
    } finally {
      setTuningBusy(false);
    }
  }

  function applyMelodyNotes(kind: "original" | "corrected") {
    const current = sessionRef.current;
    const source = kind === "corrected" ? current.melody?.correctedNotes : current.melody?.originalNotes;
    if (!source?.length) {
      setEngineError(kind === "corrected" ? "Preview a correction before writing corrected notes." : "No original melody is stored.");
      return;
    }
    const midiNotes = extractedNotesToMidi(source, current.tempoBpm);
    persist({
      ...applyExtractedMelody(current, midiNotes),
      melody: current.melody ? { ...current.melody, applied: kind } : current.melody,
    });
    setDock("piano");
    setExtractStatus(
      `Wrote ${midiNotes.length} ${kind} note${midiNotes.length === 1 ? "" : "s"} to Lead. Original recording remains on Vocal / Hum.`,
    );
  }

  const timelineTracks = useMemo(() => {
    return session.tracks.map((track) => ({
      ...track,
      clips: clipsForTrack(track, session.notesByTrack[track.id] ?? [], session.takes, session.tempoBpm),
    }));
  }, [session]);

  const selectedTrack = session.tracks.find((track) => track.id === session.selectedTrackId);
  const selectedIsAudio = selectedTrack ? isAudioTrack(selectedTrack) : false;
  const selectedNotes = selectedIsAudio ? [] : (session.notesByTrack[session.selectedTrackId] ?? []);
  const projectName = project?.name ?? "Untitled session";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#090a0d]">
      <TransportBar
        playing={playing}
        looping={session.looping}
        tempoBpm={session.tempoBpm}
        playhead={playhead}
        masterVolume={session.masterVolume}
        pianoStatus={pianoStatus}
        projectName={projectName}
        saveStatus={saveStatus}
        saveError={saveError}
        saveNotice={saveNotice}
        conflict={conflict}
        onPlayToggle={() => void handlePlayToggle()}
        onStop={handleStop}
        onLoopToggle={() => persist({ ...session, looping: !session.looping })}
        onTempoChange={(bpm) => {
          const tempoBpm = Math.min(240, Math.max(40, bpm || 40));
          persist({ ...session, tempoBpm });
          if (playing) void startPlayback(playhead);
        }}
        onMasterVolume={(masterVolume) => persist({ ...session, masterVolume })}
        onSave={() => void saveCurrentProject()}
        onSaveAs={() => void openSaveAs()}
        onRetrySave={() => void saveCurrentProject()}
        onReloadSaved={() => void reloadSavedProject()}
      />
      {loadError ? <p className="shrink-0 border-b border-red-900/50 bg-red-950/40 px-3 py-2 text-sm text-red-200">{loadError}</p> : null}
      {saveStatus === "failed" && saveError ? (
        <p className="shrink-0 border-b border-red-900/50 bg-red-950/40 px-3 py-2 text-sm text-red-200" role="alert">
          {saveError}{" "}
          <button type="button" className="underline" onClick={() => void saveCurrentProject()}>
            Retry save
          </button>
        </p>
      ) : null}
      {saveNotice && saveStatus === "saved" ? (
        <p className="shrink-0 border-b border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200">{saveNotice}</p>
      ) : null}
      {engineError ? <p className="shrink-0 border-b border-red-900/50 bg-red-950/40 px-3 py-2 text-sm text-red-200">{engineError}</p> : null}
      {extractStatus ? <p className="shrink-0 border-b border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200">{extractStatus}</p> : null}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[240px_minmax(0,1fr)]">
        <div className="hidden h-full min-h-0 overflow-hidden md:block">
          <TrackList
            tracks={session.tracks}
            instruments={instruments}
            selectedId={session.selectedTrackId}
            listRef={trackScrollRef}
            onListScroll={(event) => syncArrangementScroll(event.currentTarget, laneScrollRef.current)}
            onSelect={(id) => persist({ ...session, selectedTrackId: id })}
            onToggle={(id, key) =>
              updateTracks((tracks) => {
                if (key !== "armed") {
                  return tracks.map((track) => (track.id === id ? { ...track, [key]: !track[key] } : track));
                }
                const turningOn = !tracks.find((track) => track.id === id)?.armed;
                return tracks.map((track) => ({ ...track, armed: turningOn && track.id === id }));
              })
            }
            onVolume={(id, volume) =>
              updateTracks((tracks) => tracks.map((track) => (track.id === id ? { ...track, volume } : track)))
            }
            onInstrument={(id, instrumentId) =>
              updateTracks((tracks) =>
                tracks.map((track) => (track.id === id && !isAudioTrack(track) ? { ...track, instrumentId } : track)),
              )
            }
          />
        </div>
        <Timeline
          tracks={timelineTracks}
          selectedId={session.selectedTrackId}
          playhead={playhead}
          lanesRef={laneScrollRef}
          onLanesScroll={(event) => syncArrangementScroll(event.currentTarget, trackScrollRef.current)}
          onSelect={(id) => persist({ ...session, selectedTrackId: id })}
          onSeek={(step) => {
            setPlayhead(step);
            if (playing) void startPlayback(step);
          }}
        />
      </div>
      <div className="relative z-10 flex h-[clamp(18rem,56vh,34rem)] min-h-0 shrink-0 flex-col overflow-hidden border-t border-zinc-800">
        <div className="flex shrink-0 gap-1 bg-[#101218] px-2 py-1" role="tablist" aria-label="Studio docks">
          <DockTab active={dock === "piano"} onClick={() => setDock("piano")}>
            Piano roll
          </DockTab>
          <DockTab active={dock === "record"} onClick={() => setDock("record")}>
            Record
          </DockTab>
          <DockTab active={dock === "melody"} onClick={() => setDock("melody")}>
            Melody
          </DockTab>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {dock === "piano" ? (
            selectedIsAudio ? (
              <div className="flex h-full items-center px-4 text-sm text-zinc-400">
                Vocal / Hum plays recorded microphone audio only. Select a MIDI track to edit piano-roll notes.
              </div>
            ) : (
              <PianoRoll notes={selectedNotes} playhead={playhead} onChange={updateNotes} />
            )
          ) : dock === "melody" ? (
            <MelodyAssistant
              melody={session.melody ?? null}
              tempoBpm={session.tempoBpm}
              busy={tuningBusy}
              onTune={handleTuneMelody}
              onApplyOriginal={() => applyMelodyNotes("original")}
              onApplyCorrected={() => applyMelodyNotes("corrected")}
            />
          ) : (
            <div className="h-full overflow-auto">
              <RecordDeck
                compact
                takes={session.takes}
                onTake={(take) => handleTake(take)}
                onExtractMelody={handleExtractMelody}
                onDeleteTake={handleDeleteTake}
              />
            </div>
          )}
        </div>
      </div>
      <SaveProjectModal
        open={saveAsOpen}
        busy={saveAsBusy}
        error={saveAsError}
        defaultName={project?.name ? `${project.name} copy` : "Untitled session"}
        defaultTempo={session.tempoBpm}
        existingNames={existingNames}
        onClose={() => {
          setSaveAsOpen(false);
          setSaveAsError(null);
        }}
        onSave={handleSaveAs}
      />
    </div>
  );
}

function clipsForTrack(track: StudioTrack, notes: MidiNote[], takes: TakeMeta[], tempoBpm: number): StudioClip[] {
  const clips: StudioClip[] = [];
  if (!isAudioTrack(track) && notes.length > 0) {
    const start = Math.min(...notes.map((note) => note.startStep));
    const end = Math.max(...notes.map((note) => note.startStep + note.durationSteps));
    clips.push({
      id: `${track.id}-midi`,
      startStep: start,
      lengthSteps: Math.max(STEPS_PER_BEAT, end - start),
      label: "MIDI",
      kind: "midi",
    });
  }
  for (const take of takes.filter((item) => item.trackId === track.id && isAudioTrack(track))) {
    const lengthSteps = Math.max(STEPS_PER_BEAT, Math.round(take.duration / (60 / tempoBpm / STEPS_PER_BEAT)));
    clips.push({
      id: take.id,
      startStep: take.startStep,
      lengthSteps: Math.min(TOTAL_STEPS - take.startStep, lengthSteps),
      label: take.name,
      kind: "audio",
    });
  }
  return clips;
}

function DockTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`rounded px-3 py-1 text-xs ${active ? "bg-amber-500 text-zinc-950" : "text-zinc-400 hover:bg-zinc-800"}`}
    >
      {children}
    </button>
  );
}
