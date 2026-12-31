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
import { downloadBlob, exportFilename } from "@/lib/download";
import { midiBlob } from "@/lib/midi-export";
import { studioEngine, type EngineTake } from "@/lib/engine";
import { consumeRecoveryNotice } from "@/lib/build-version";
import { LEAVE_WARNING, setLeaveGuard, setReloadBlocker, setWorkPreserver } from "@/lib/leave-guard";
import {
  assertReadableSession,
  CONFLICT_MESSAGE,
  unreadableSession,
  loadTakeAudio,
  offlineBase,
  resolveSession,
  saveProjectSession,
  saveSessionAsNewProject,
  UNKNOWN_BASE,
  uploadMissingTakes,
} from "@/lib/project-sync";
import { beginSaveAs, dismissSaveAs, finishSaveAs, listPendingSaveAs, type PendingSaveAs } from "@/lib/save-as-requests";
import { isTakeReferencedElsewhere, removeDraft, TabCopy, type TabDraft } from "@/lib/tab-sync";
import {
  applyExtractedMelody,
  attachTakeToSession,
  clearPendingInstrument,
  deleteTakeFromSession,
  DEFAULT_TUNING,
  emptySession,
  arrangementStepsForSession,
  extractedNotesToMidi,
  leadMidiTrack,
  loadSession,
  readSyncState,
  writeSyncState,
  readPendingInstrument,
  normalizeSession,
  sessionFingerprint,
  sessionFromProject,
  writeActiveProjectId,
  type StudioSession,
  type TakeMeta,
} from "@/lib/session-store";
import {
  STEPS_PER_BEAT,
  clampPlayhead,
  isAudioTrack,
  takeLengthSteps,
  transportAfterStep,
  type MidiNote,
  type StudioClip,
  type StudioTrack,
} from "@/lib/studio";
import type { Instrument, Project, TuningOptions } from "@/lib/types";

type Dock = "piano" | "record" | "melody";

const AUTOSAVE_MS = 2000;
const REMOTE_CHECK_MS = 15_000;
const TAB_CONFLICT_MESSAGE =
  "Edit conflict: this project was also changed in another tab. Autosave is paused and your edits are kept separately.";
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
  const [blocked, setBlocked] = useState<string | null>(null);
  const [session, setSession] = useState<StudioSession>(() => emptySession(projectId ?? null));
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [dock, setDock] = useState<Dock>("piano");
  const [engineError, setEngineError] = useState<string | null>(null);
  const [extractStatus, setExtractStatus] = useState<string | null>(null);
  const [tuningBusy, setTuningBusy] = useState(false);
  const [pianoStatus, setPianoStatus] = useState("Loading piano samples…");
  const [pianoFailed, setPianoFailed] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [conflict, setConflictState] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [otherDrafts, setOtherDrafts] = useState<TabDraft[]>([]);
  const [pendingSaveAs, setPendingSaveAs] = useState<PendingSaveAs | null>(null);
  const [finishedSaveAs, setFinishedSaveAs] = useState<{ requestId: string; project: Project } | null>(null);
  const conflictRef = useRef(false);
  const outdatedRef = useRef(false);
  const tabRef = useRef<TabCopy | null>(null);
  const statusRef = useRef<SaveStatus>("saved");
  const [hydrated, setHydrated] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsBusy, setSaveAsBusy] = useState(false);
  const [saveAsError, setSaveAsError] = useState<string | null>(null);
  const [existingNames, setExistingNames] = useState<string[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const takesLoadingRef = useRef<Promise<void>>(Promise.resolve());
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
  const dirtyRef = useRef(false);
  const projectRef = useRef<Project | null>(null);
  sessionRef.current = session;
  projectRef.current = project;
  statusRef.current = saveStatus;

  const setConflict = useCallback((value: boolean) => {
    conflictRef.current = value;
    setConflictState(value);
  }, []);
  const markOutdated = useCallback((value: boolean) => {
    outdatedRef.current = value;
    setOutdated(value);
  }, []);
  const setBase = useCallback((value: string | null) => {
    lastSavedAtRef.current = value;
    tabRef.current?.setBase(value);
  }, []);
  const enterConflict = useCallback(
    (message: string) => {
      statusRef.current = "failed";
      setSaveStatus("failed");
      setSaveNotice(null);
      setSaveError(message);
      setConflict(true);
      markOutdated(false);
    },
    [markOutdated, setConflict],
  );

  // True while showing a blank stand-in for a project that failed to load.
  const placeholderRef = useRef(false);
  const reloadSavedRef = useRef<() => Promise<void>>(async () => {});
  const openSaveAsRef = useRef<() => Promise<void>>(async () => {});

  const persist = useCallback((next: StudioSession, options?: { dirty?: boolean }) => {
    const normalized = normalizeSession(next);
    const editing = options?.dirty !== false && !hydratingRef.current;
    if (editing && sessionFingerprint(normalized) === sessionFingerprint(sessionRef.current)) {
      return localPersistOkRef.current;
    }
    sessionRef.current = normalized;
    setSession(normalized);
    if (options?.dirty !== false) placeholderRef.current = false;
    const tab = tabRef.current;
    if (editing && tab && outdatedRef.current) tab.detach();
    localPersistOkRef.current = placeholderRef.current || !tab || tab.write(normalized);
    if (editing && tab?.detached) {
      if (!conflictRef.current) enterConflict(TAB_CONFLICT_MESSAGE);
      if (!localPersistOkRef.current) setSaveError(`${TAB_CONFLICT_MESSAGE} The local recovery copy could not be written.`);
    } else if (editing && conflictRef.current) {
      // Stay in conflict until the user chooses how to resolve it.
    } else if (editing) {
      statusRef.current = "unsaved";
      setSaveStatus("unsaved");
      setSaveNotice(null);
      setSaveError(localPersistOkRef.current ? null : "Local recovery copy could not be written.");
      setConflict(false);
    }
    return localPersistOkRef.current;
  }, [enterConflict, setConflict]);

  const loadTakeBuffers = useCallback(async (takes: TakeMeta[]) => {
    const results = await Promise.allSettled(
      takes.map(async (take) => {
        const blob = await loadTakeAudio(sessionRef.current.projectId, take);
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
        `${failed} saved take${failed === 1 ? "" : "s"} could not be loaded. Other recordings remain available.`,
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    hydratingRef.current = true;
    setHydrated(false);
    setBlocked(null);
    setPlayhead(0);
    setPlaying(false);
    transportRef.current = "stopped";
    studioEngine.stop();

    async function hydrate() {
      writeActiveProjectId(projectId ?? null);
      let next = loadSession(projectId ?? null) ?? emptySession(projectId ?? null);
      let nextStatus: SaveStatus = projectId ? "saved" : loadSession(null) ? "unsaved" : "saved";
      let nextConflict = false;
      const tab = new TabCopy(projectId ?? null);
      tabRef.current = tab;
      setBase(null);
      setConflict(false);
      markOutdated(false);
      setFinishedSaveAs(null);
      setPendingSaveAs(null);
      placeholderRef.current = false;

      let remote: Project | null = null;
      let failure: unknown = null;
      if (projectId) {
        try {
          remote = await api.getProject(projectId);
        } catch (error: unknown) {
          failure = error ?? new Error("Could not load project");
        }
        if (cancelled) return;
      }
      const problem = unreadableSession(projectId ?? null, remote);
      if (problem) {
        // Stay unhydrated so nothing is edited, stored locally or autosaved.
        tabRef.current = null;
        setBlocked(problem);
        return;
      }
      tab.resync();
      next = loadSession(projectId ?? null) ?? emptySession(projectId ?? null);
      const draft = tab.reclaim();

      if (draft) {
        setProject(remote);
        setLoadError(failure ? (failure instanceof ApiError ? failure.message : "Could not load project") : null);
        next = draft.session;
        setBase(draft.baseUpdatedAt ?? (projectId ? UNKNOWN_BASE : null));
        nextStatus = "failed";
        nextConflict = true;
        setSaveError(TAB_CONFLICT_MESSAGE);
      } else if (projectId) {
        try {
          if (!remote) throw failure;
          setProject(remote);
          const resolved = resolveSession(remote);
          setBase(resolved.baseUpdatedAt);
          next = resolved.session;
          if (resolved.status === "conflict") {
            nextStatus = "failed";
            nextConflict = true;
            setSaveError(CONFLICT_MESSAGE);
          } else {
            nextStatus = resolved.status;
          }
          if (resolved.status === "saved") {
            // Move recordings that so far existed only in this browser onto the server.
            uploadMissingTakes(projectId, next.takes).catch(() => {
              if (!cancelled) setEngineError("Some recordings could not be uploaded. Click Save to try again.");
            });
          }
          setLoadError(null);
        } catch (error: unknown) {
          if (cancelled) return;
          setProject(null);
          placeholderRef.current = !loadSession(projectId);
          setBase(offlineBase(projectId));
          setLoadError(error instanceof ApiError ? error.message : "Could not load project");
          nextStatus = "failed";
          setSaveError(error instanceof ApiError ? error.message : "Could not load project");
        }
      } else {
        setProject(null);
      }

      const pending = placeholderRef.current ? null : readPendingInstrument();
      if (pending) {
        next = {
          ...next,
          tracks: next.tracks.map((track) =>
            track.id === next.selectedTrackId && !isAudioTrack(track) ? { ...track, instrumentId: pending } : track,
          ),
        };
        clearPendingInstrument();
        if (nextStatus !== "failed") nextStatus = "unsaved";
      }

      if (cancelled) return;
      persist({ ...next, projectId: projectId ?? null }, { dirty: false });
      setSaveStatus(nextStatus);
      setConflict(nextConflict);
      if (nextStatus !== "failed") setSaveError(null);
      setOtherDrafts(tab.otherDrafts());
      const pendingRequests = listPendingSaveAs(projectId).filter((item) => !item.dismissed);
      void (async () => {
        for (const request of pendingRequests) {
          try {
            const done = await api.findSaveAsResult(request.id);
            if (cancelled) return;
            if (done) {
              setFinishedSaveAs({ requestId: request.id, project: done });
              return;
            }
          } catch (error) {
            if (error instanceof ApiError && error.status === 410) finishSaveAs(projectId, request.id);
          }
        }
      })();
      if (consumeRecoveryNotice() && nextStatus === "unsaved") {
        setExtractStatus("Your unsaved work was restored after the update.");
      }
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
  }, [markOutdated, persist, projectId, setBase, setConflict]);

  useEffect(() => {
    if (!hydrated) return;
    buffersRef.current = new Map();
    setEngineError(null);
    takesLoadingRef.current = loadTakeBuffers(sessionRef.current.takes);
  }, [hydrated, loadTakeBuffers, projectId]);

  useEffect(() => {
    api.listInstruments().then(setInstruments).catch(() => setInstruments([]));
  }, []);

  useEffect(() => {
    const update = () => {
      const { status } = studioEngine.pianoProgress();
      setPianoStatus(studioEngine.pianoProgressLabel());
      setPianoFailed(status === "partial" || status === "fallback");
    };
    const unsubscribe = studioEngine.subscribePiano(update);
    const onOnline = () => {
      const { status } = studioEngine.pianoProgress();
      if (status === "partial" || status === "fallback") void studioEngine.retryPiano();
    };
    window.addEventListener("online", onOnline);
    return () => {
      unsubscribe();
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    // Preload samples for the notes in this session, including newly edited ones.
    const timer = window.setTimeout(() => void studioEngine.preloadPiano(session.tracks, session.notesByTrack), 150);
    return () => window.clearTimeout(timer);
  }, [hydrated, session.notesByTrack, session.tracks]);

  useEffect(() => {
    studioEngine.setMasterVolume(session.masterVolume);
  }, [session.masterVolume]);

  useEffect(() => {
    studioEngine.applyMix(session.tracks);
  }, [session.tracks]);

  const resolveCurrentProjectId = useCallback((): string | null => {
    if (isProjectId(projectId)) return projectId;
    // Never fall back to the shared active project: another tab may have changed it.
    return isProjectId(sessionRef.current.projectId) ? sessionRef.current.projectId : null;
  }, [projectId]);

  const clearSaveErrors = useCallback(() => {
    setSaveError(null);
    setSaveAsError(null);
    setConflict(false);
    markOutdated(false);
  }, [markOutdated, setConflict]);

  const saveCurrentProject = useCallback(async () => {
    if (hydratingRef.current || saveAsInFlightRef.current) return;
    const current = sessionRef.current;
    const currentProjectId = resolveCurrentProjectId();
    const tab = tabRef.current;
    if (conflictRef.current) {
      // Retrying cannot succeed; the conflict banner offers the recovery choices.
      return;
    }
    if (outdatedRef.current) {
      await reloadSavedRef.current();
      return;
    }
    if (!currentProjectId) {
      void openSaveAsRef.current();
      return;
    }
    if (saveInFlightRef.current) return;
    if (placeholderRef.current) {
      await reloadSavedRef.current();
      return;
    }
    if (current.projectId && current.projectId !== currentProjectId) {
      setSaveStatus("failed");
      setSaveNotice(null);
      setSaveError("This session belongs to a different project. Use Save As to avoid overwriting another project.");
      setConflict(true);
      return;
    }
    if (tab?.sharedChanged()) {
      tab.detach();
      tab.write(current);
      enterConflict(TAB_CONFLICT_MESSAGE);
      return;
    }
    saveInFlightRef.current = true;
    setSaveStatus("saving");
    setSaveNotice(null);
    setSaveError(null);
    try {
      let expectedUpdatedAt = lastSavedAtRef.current ?? projectRef.current?.updated_at;
      if (!expectedUpdatedAt) {
        // The project never loaded, so this copy has no known base version.
        const remote = await api.getProject(currentProjectId);
        if (remote.session) throw new ApiError(CONFLICT_MESSAGE, 409);
        expectedUpdatedAt = remote.updated_at;
      }
      const saved = await saveProjectSession(currentProjectId, current, {
        name: projectRef.current?.name,
        expectedUpdatedAt,
        recordSync: false,
      });
      // The workspace may have switched to another project while this save ran.
      if (sessionRef.current.projectId !== current.projectId || tabRef.current !== tab) {
        if (tab) tab.recordSave(saved.updated_at, current, current);
        return;
      }
      setBase(saved.updated_at);
      setProject(saved);
      setLoadError(null);
      const editedMeanwhile = sessionFingerprint(sessionRef.current) !== sessionFingerprint(current);
      tab?.recordSave(saved.updated_at, current, sessionRef.current);
      if (tab?.detached) {
        enterConflict(TAB_CONFLICT_MESSAGE);
        return;
      }
      if (tab?.sharedChanged()) {
        // Another tab moved on after this save landed; leave its copy alone.
        clearSaveErrors();
        setSaveStatus("saved");
        markOutdated(true);
        return;
      }
      persist({ ...sessionRef.current, projectId: currentProjectId }, { dirty: false });
      writeActiveProjectId(currentProjectId);
      setSaveStatus(editedMeanwhile ? "unsaved" : "saved");
      clearSaveErrors();
      setSaveNotice(editedMeanwhile ? null : "Project saved successfully");
    } catch (error) {
      if (sessionRef.current.projectId !== current.projectId || tabRef.current !== tab) return;
      const message = error instanceof ApiError ? error.message : "Save failed. Check the API and retry.";
      if (tab?.detached) {
        enterConflict(TAB_CONFLICT_MESSAGE);
        return;
      }
      if (error instanceof ApiError && error.status === 409) {
        enterConflict(message);
        return;
      }
      setSaveStatus("failed");
      setSaveNotice(null);
      setSaveError(message);
      setConflict(false);
    } finally {
      saveInFlightRef.current = false;
    }
  }, [clearSaveErrors, enterConflict, markOutdated, persist, resolveCurrentProjectId, setBase, setConflict]);

  const reloadSavedProject = useCallback(async () => {
    const currentProjectId = resolveCurrentProjectId();
    const tab = tabRef.current;
    if (!tab || saveInFlightRef.current) return;
    if (!currentProjectId) {
      tab.release();
      tab.resync();
      const latest = loadSession(null) ?? emptySession(null);
      persist(latest, { dirty: false });
      setSaveStatus("unsaved");
      clearSaveErrors();
      setOtherDrafts(tab.otherDrafts());
      buffersRef.current = new Map();
      await loadTakeBuffers(latest.takes);
      return;
    }
    try {
      const remote = await api.getProject(currentProjectId);
      if (tabRef.current !== tab) return;
      // Checked before the draft is released, so unsaved edits survive.
      assertReadableSession(currentProjectId, remote);
      const backendSession = sessionFromProject(currentProjectId, remote.session ?? null, remote.tempo_bpm);
      // If another tab owns the shared copy, keep any unsaved edits it holds there.
      const otherTabOwns = !tab.ownsShared();
      tab.release();
      tab.resync();
      placeholderRef.current = false;
      setProject(remote);
      setEngineError(null);
      clearSaveErrors();
      if (otherTabOwns && !tab.sharedIsSaved()) {
        const resolved = resolveSession(remote);
        setBase(resolved.baseUpdatedAt);
        persist(resolved.session, { dirty: false });
        if (resolved.status === "conflict") enterConflict(CONFLICT_MESSAGE);
        else setSaveStatus(resolved.status);
      } else {
        setBase(remote.updated_at);
        writeSyncState(currentProjectId, remote.updated_at, backendSession);
        persist(backendSession ?? emptySession(currentProjectId, remote.tempo_bpm), { dirty: false });
        setSaveStatus(backendSession ? "saved" : "unsaved");
      }
      setOtherDrafts(tab.otherDrafts());
      setSaveNotice(null);
      setLoadError(null);
      buffersRef.current = new Map();
      await loadTakeBuffers(sessionRef.current.takes);
    } catch (error) {
      setSaveError(error instanceof ApiError ? error.message : "Could not reload the saved project.");
    }
  }, [clearSaveErrors, enterConflict, loadTakeBuffers, persist, resolveCurrentProjectId, setBase]);
  reloadSavedRef.current = reloadSavedProject;

  function discardAndReload() {
    if (conflictRef.current && !window.confirm("Discard the edits in this tab and load the latest version?")) return;
    void reloadSavedProject();
  }

  function restoreDraft(draft: TabDraft) {
    const tab = tabRef.current;
    if (!tab || saveInFlightRef.current) return;
    if (statusRef.current !== "saved" && tab.projectId && !tab.detached) {
      // Keep this tab's own unsaved edits recoverable before switching.
      tab.detach(true);
      if (!tab.write(sessionRef.current)) {
        tab.release();
        setEngineError("Your current edits could not be kept, so the other edits were not opened.");
        return;
      }
    }
    tab.adopt(draft);
    if (tab.projectId) setBase(draft.baseUpdatedAt ?? UNKNOWN_BASE);
    placeholderRef.current = false;
    persist(draft.session, { dirty: false });
    enterConflict(TAB_CONFLICT_MESSAGE);
    setOtherDrafts(tab.otherDrafts());
    buffersRef.current = new Map();
    takesLoadingRef.current = loadTakeBuffers(draft.session.takes);
  }

  function discardDraft(draft: TabDraft) {
    const tab = tabRef.current;
    if (!tab || !window.confirm("Permanently discard these recovered edits?")) return;
    removeDraft(tab.projectId, draft.id);
    setOtherDrafts(tab.otherDrafts());
  }

  useEffect(() => {
    const tab = tabRef.current;
    if (!hydrated || !tab) return;
    let cancelled = false;

    const noticeExternalChange = () => {
      if (cancelled || tabRef.current !== tab || conflictRef.current || placeholderRef.current) return;
      if (statusRef.current === "saved" || (!tab.projectId && !dirtyRef.current)) {
        markOutdated(true);
        return;
      }
      if (tab.sharedChanged()) tab.detach();
      localPersistOkRef.current = tab.write(sessionRef.current);
      enterConflict(tab.detached ? TAB_CONFLICT_MESSAGE : CONFLICT_MESSAGE);
    };

    const onStorage = (event: StorageEvent) => {
      if (!event.key || !tab.storageKeys.includes(event.key) || saveInFlightRef.current) return;
      if (tab.sharedChanged()) {
        noticeExternalChange();
        return;
      }
      // Another tab stored identical content under a newer version.
      const sync = tab.projectId ? readSyncState(tab.projectId) : null;
      if (sync && statusRef.current === "saved" && sync.fingerprint === sessionFingerprint(sessionRef.current)) {
        setBase(sync.updatedAt);
      }
    };

    const checkRemote = async () => {
      const id = tab.projectId;
      if (!id || document.visibilityState !== "visible" || saveInFlightRef.current || conflictRef.current) return;
      const base = lastSavedAtRef.current;
      if (!base || !projectRef.current) return;
      const remote = await api.getProject(id).catch(() => null);
      if (cancelled || !remote || saveInFlightRef.current || lastSavedAtRef.current !== base) return;
      if (remote.updated_at === base) return;
      const stored = sessionFromProject(id, remote.session ?? null, remote.tempo_bpm);
      if (stored && sessionFingerprint(stored) === sessionFingerprint(sessionRef.current)) {
        if (statusRef.current === "saved") setBase(remote.updated_at);
        return;
      }
      noticeExternalChange();
    };

    const onFocus = () => void checkRemote();
    const timer = window.setInterval(onFocus, REMOTE_CHECK_MS);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
    };
  }, [enterConflict, hydrated, markOutdated, setBase]);

  useEffect(() => {
    if (!hydrated || !resolveCurrentProjectId() || saveStatus !== "unsaved" || saveAsOpen || conflict || outdated) return;
    const timer = window.setTimeout(() => {
      void saveCurrentProject();
    }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [conflict, hydrated, outdated, resolveCurrentProjectId, saveAsOpen, saveCurrentProject, saveStatus, session]);

  useEffect(() => {
    setReloadBlocker("playback", playing);
    setReloadBlocker("saving", saveStatus === "saving" || saveAsBusy);
    return () => {
      setReloadBlocker("playback", false);
      setReloadBlocker("saving", false);
    };
  }, [playing, saveAsBusy, saveStatus]);

  useEffect(() => {
    setWorkPreserver(() => {
      if (hydratingRef.current || placeholderRef.current) {
        dirtyRef.current = false;
        return true;
      }
      if (outdatedRef.current) return true;
      if (!tabRef.current?.write(sessionRef.current)) return !dirtyRef.current;
      dirtyRef.current = false;
      return true;
    });
    return () => setWorkPreserver(null);
  }, []);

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
    const pending = listPendingSaveAs(projectId);
    setPendingSaveAs(pending.find((item) => !item.dismissed) ?? null);
    try {
      const projects = await api.listProjects();
      // A project created by an interrupted attempt is reused, so it is not a name clash.
      const own = new Set(pending.map((item) => item.id));
      setExistingNames(projects.filter((item) => !own.has(item.id)).map((item) => item.name));
    } catch {
      setExistingNames([]);
    }
    setSaveAsOpen(true);
  }

  openSaveAsRef.current = openSaveAs;

  async function handleSaveAs(payload: { name: string; tempo_bpm: number }) {
    if (saveAsInFlightRef.current) return;
    if (saveInFlightRef.current) {
      setSaveAsError("A save is still in progress. Try again in a moment.");
      return;
    }
    saveAsInFlightRef.current = true;
    setSaveAsBusy(true);
    setSaveAsError(null);
    const current = { ...sessionRef.current, tempoBpm: payload.tempo_bpm };
    // The key is stored before sending, so an identical retry after a reload reuses it.
    const { request, retry } = beginSaveAs(projectId, payload.name, current);
    try {
      const { project: saved, session: cloned } = await saveSessionAsNewProject(current, {
        name: payload.name,
        sourceProjectId: isProjectId(current.projectId) ? current.projectId : null,
        requestId: request.id,
        retry,
      });
      finishSaveAs(projectId, request.id);
      tabRef.current?.release();
      tabRef.current = new TabCopy(saved.id);
      setFinishedSaveAs(null);
      setOtherDrafts([]);
      writeActiveProjectId(saved.id);
      placeholderRef.current = false;
      sessionRef.current = cloned;
      setSession(cloned);
      setProject(saved);
      setBase(saved.updated_at);
      setSaveStatus("saved");
      clearSaveErrors();
      setSaveNotice("Project saved successfully");
      setSaveAsOpen(false);
      dirtyRef.current = false;
      setLeaveGuard(false);
      router.replace(`/studio?project=${saved.id}`);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 410)) finishSaveAs(projectId, request.id);
      setSaveAsError(
        error instanceof TypeError
          ? "Could not reach the server. Your current session is unchanged; please retry."
          : error instanceof Error
            ? error.message
            : "Save As failed.",
      );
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
      const arrangementSteps = arrangementStepsForSession(sessionRef.current);
      const transport = transportAfterStep(nextHead, arrangementSteps, sessionRef.current.looping);
      if (transport.looped) {
        if (!restartingRef.current) {
          restartingRef.current = true;
          void startPlayback(0, true).finally(() => {
            restartingRef.current = false;
          });
        }
        frame = window.requestAnimationFrame(tick);
        return;
      }
      if (transport.ended) {
        playGenRef.current += 1;
        transportRef.current = "stopped";
        studioEngine.finish();
        setPlaying(false);
        setPlayhead(transport.playhead);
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

  async function startPlayback(fromStep: number, keepTails = false) {
    const gen = ++playGenRef.current;
    transportRef.current = "playing";
    try {
      setEngineError(null);
      await takesLoadingRef.current;
      if (gen !== playGenRef.current) return;
      const arrangementSteps = arrangementStepsForSession(sessionRef.current);
      await studioEngine.play({
        tempoBpm: sessionRef.current.tempoBpm,
        playhead: clampPlayhead(fromStep, arrangementSteps),
        looping: sessionRef.current.looping,
        tracks: sessionRef.current.tracks,
        notesByTrack: sessionRef.current.notesByTrack,
        takes: engineTakes(),
        arrangementSteps,
        keepTails,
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
    const arrangementSteps = arrangementStepsForSession(sessionRef.current);
    await startPlayback(playhead >= arrangementSteps ? 0 : playhead);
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
    const tab = tabRef.current;
    const diverged = Boolean(tab && (tab.detached || outdatedRef.current || conflictRef.current || tab.sharedChanged()));
    const next = await deleteTakeFromSession(current, takeId, isTakeReferencedElsewhere(current.projectId, takeId, diverged));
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
    if (midiNotes.length !== result.notes.length) {
      throw new Error("Extracted notes could not be placed on the Lead track.");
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
  const arrangementSteps = arrangementStepsForSession(session);

  useEffect(() => {
    setPlayhead((current) => clampPlayhead(current, arrangementSteps));
  }, [arrangementSteps]);
  const projectName = project?.name ?? "Untitled session";

  function handleExportMidi() {
    try {
      const current = sessionRef.current;
      downloadBlob(midiBlob(current), exportFilename(projectRef.current?.name ?? projectName, "mid"));
      setEngineError(null);
      setSaveNotice("MIDI exported");
    } catch (error) {
      setSaveNotice(null);
      setEngineError(error instanceof Error ? error.message : "MIDI export failed.");
    }
  }

  if (blocked) {
    return (
      <div className="rounded-xl border border-red-900/60 bg-red-950/40 p-4 text-sm text-red-200" role="alert">
        <p className="font-medium">This project cannot be opened</p>
        <p className="mt-1">{blocked}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#090a0d]">
      <TransportBar
        playing={playing}
        looping={session.looping}
        tempoBpm={session.tempoBpm}
        playhead={playhead}
        masterVolume={session.masterVolume}
        pianoStatus={pianoStatus}
        onRetryPiano={pianoFailed ? () => void studioEngine.retryPiano() : undefined}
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
        onExportMidi={handleExportMidi}
        onRetrySave={() => void saveCurrentProject()}
        onReloadSaved={discardAndReload}
      />
      {loadError ? <p className="shrink-0 border-b border-red-900/50 bg-red-950/40 px-3 py-2 text-sm text-red-200">{loadError}</p> : null}
      {conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-2 text-sm text-red-200" role="alert" aria-label="Edit conflict">
          <span className="mr-auto">{saveError ?? TAB_CONFLICT_MESSAGE}</span>
          <button type="button" className="rounded bg-amber-500 px-2 py-1 font-medium text-zinc-950" onClick={() => void openSaveAs()}>
            Save mine as a new project
          </button>
          <button type="button" className="rounded border border-red-300/50 px-2 py-1" onClick={discardAndReload}>
            Discard mine and load latest
          </button>
        </div>
      ) : null}
      {outdated && !conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-700/60 bg-amber-950/40 px-3 py-2 text-sm text-amber-100" role="status">
          <span className="mr-auto">This project was changed in another tab or window. Load the latest version before editing.</span>
          <button type="button" className="rounded bg-amber-500 px-2 py-1 font-medium text-zinc-950" onClick={() => void reloadSavedProject()}>
            Load latest version
          </button>
        </div>
      ) : null}
      {otherDrafts[0] && !conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-700/60 bg-amber-950/40 px-3 py-2 text-sm text-amber-100" role="status">
          <span className="mr-auto">
            Unsaved edits from another tab ({new Date(otherDrafts[0].savedAt).toLocaleString()}) can be recovered.
          </span>
          <button type="button" className="underline" onClick={() => restoreDraft(otherDrafts[0])}>
            Open recovered edits
          </button>
          <button type="button" className="underline" onClick={() => discardDraft(otherDrafts[0])}>
            Discard
          </button>
        </div>
      ) : null}
      {finishedSaveAs ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-emerald-900/50 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200" role="status">
          <span className="mr-auto">Your interrupted Save As was completed as &ldquo;{finishedSaveAs.project.name}&rdquo;.</span>
          <button
            type="button"
            className="underline"
            onClick={() => {
              finishSaveAs(projectId, finishedSaveAs.requestId);
              setFinishedSaveAs(null);
              router.push(`/studio?project=${finishedSaveAs.project.id}`);
            }}
          >
            Open project
          </button>
          <button
            type="button"
            className="underline"
            onClick={() => {
              dismissSaveAs(projectId, finishedSaveAs.requestId);
              setFinishedSaveAs(null);
            }}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {saveStatus === "failed" && saveError && !conflict ? (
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
          arrangementSteps={arrangementSteps}
          lanesRef={laneScrollRef}
          onLanesScroll={(event) => syncArrangementScroll(event.currentTarget, trackScrollRef.current)}
          onSelect={(id) => persist({ ...session, selectedTrackId: id })}
          onSeek={(step) => {
            const next = clampPlayhead(step, arrangementSteps);
            setPlayhead(next);
            if (playing) void startPlayback(next);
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
              <PianoRoll notes={selectedNotes} playhead={playhead} arrangementSteps={arrangementSteps} onChange={updateNotes} />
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
                projectId={session.projectId}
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
        defaultName={pendingSaveAs?.name ?? (project?.name ? `${project.name} copy` : "Untitled session")}
        defaultTempo={pendingSaveAs?.tempoBpm ?? session.tempoBpm}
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
    const lengthSteps = Math.max(STEPS_PER_BEAT, takeLengthSteps(take.duration, tempoBpm));
    clips.push({
      id: take.id,
      startStep: take.startStep,
      lengthSteps,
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
