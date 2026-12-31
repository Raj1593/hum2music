"use client";

import { useEffect, useRef, useState } from "react";
import { RecordDeck, type CapturedTake } from "@/components/studio/RecordDeck";
import { ApiError, api } from "@/lib/api";
import { blobToWavBlob } from "@/lib/audio";
import { setReloadBlocker } from "@/lib/leave-guard";
import { offlineBase, resolveSession, saveProjectSession, unreadableSession } from "@/lib/project-sync";
import { isTakeReferencedElsewhere, TabCopy } from "@/lib/tab-sync";
import {
  emptySession,
  loadSession,
  readActiveProjectId,
  readSyncState,
  DEFAULT_TUNING,
  applyExtractedMelody,
  attachTakeToSession,
  deleteTakeFromSession,
  extractedNotesToMidi,
  leadMidiTrack,
  type StudioSession,
} from "@/lib/session-store";

export default function RecordPage() {
  const [session, setSession] = useState<StudioSession | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const baseRef = useRef<string | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const tabRef = useRef<TabCopy | null>(null);
  const latestRef = useRef<StudioSession | null>(null);
  const pendingRef = useRef(0);

  /** Build on the newest local copy of the project this page opened, even if another tab switched projects. */
  function currentSession(): StudioSession {
    const tab = tabRef.current;
    const projectId = tab?.projectId ?? null;
    if (tab?.detached && latestRef.current) return latestRef.current;
    if (tab?.sharedChanged()) {
      // Adopt edits from another tab together with the version they are based on.
      tab.resync();
      if (projectId && pendingRef.current === 0) baseRef.current = readSyncState(projectId)?.updatedAt ?? null;
    }
    return loadSession(projectId) ?? latestRef.current ?? emptySession(projectId);
  }

  function commit(next: StudioSession) {
    const tab = tabRef.current;
    if (!tab) return;
    tab.setBase(baseRef.current);
    tab.write(next);
    latestRef.current = next;
    setSession(next);
    if (tab.detached) {
      setSyncError("This project was changed in another tab at the same time. Your changes are kept separately. Open Music Studio to recover them.");
      return;
    }
    const projectId = next.projectId;
    if (!projectId) return;
    setReloadBlocker("saving", true);
    pendingRef.current += 1;
    queueRef.current = queueRef.current.then(async () => {
      try {
        const expectedUpdatedAt = baseRef.current;
        if (!expectedUpdatedAt) throw new Error("Project version unknown");
        const latest = latestRef.current ?? next;
        const saved = await saveProjectSession(projectId, latest, { expectedUpdatedAt, recordSync: false });
        baseRef.current = saved.updated_at;
        tab.recordSave(saved.updated_at, latest, latestRef.current ?? latest);
        setSyncError(null);
      } catch (error) {
        const reason = error instanceof ApiError ? error.message : "The server could not be reached.";
        setSyncError(`${reason} Your changes are kept in this browser. Open Music Studio to finish saving.`);
      } finally {
        pendingRef.current -= 1;
        setReloadBlocker("saving", pendingRef.current > 0);
      }
    });
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const projectId = readActiveProjectId();
      const tab = new TabCopy(projectId);
      const refuse = (problem: string | null) => {
        if (!problem) return false;
        tabRef.current = null;
        setBlocked(true);
        setSyncError(`This project cannot be opened. ${problem}`);
        return true;
      };
      if (refuse(unreadableSession(projectId))) return;
      tabRef.current = tab;
      if (projectId) {
        try {
          const remote = await api.getProject(projectId);
          if (cancelled) return;
          if (refuse(unreadableSession(projectId, remote))) return;
          const resolved = resolveSession(remote);
          tab.resync();
          baseRef.current = resolved.baseUpdatedAt;
          tab.write(resolved.session);
          latestRef.current = resolved.session;
          setSession(resolved.session);
          if (resolved.status === "unsaved") commit(resolved.session);
          if (resolved.status === "conflict") {
            setSyncError("This project was changed elsewhere. Open Music Studio to resolve the conflict.");
          }
          return;
        } catch {
          if (cancelled) return;
          tab.resync();
          baseRef.current = offlineBase(projectId);
        }
      }
      tab.resync();
      const stored = loadSession(projectId) ?? emptySession(projectId);
      // Do not store a blank stand-in for a project that could not be loaded.
      if (!projectId) tab.write(stored);
      latestRef.current = stored;
      setSession(stored);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleTake(captured: CapturedTake) {
    if (!session) throw new Error("The project is still loading. Try again in a moment.");
    const current = currentSession();
    const attached = await attachTakeToSession(current, captured, 0);
    const latest = currentSession();
    const next = attached === current ? latest : { ...latest, takes: [attached.takes[0], ...latest.takes] };
    commit(next);
    return next.takes[0]?.id;
  }

  async function handleExtractMelody(captured: CapturedTake): Promise<string> {
    const opened = currentSession();
    const lead = leadMidiTrack(opened);
    if (!lead) {
      throw new Error("No Lead MIDI track is available for extracted notes.");
    }

    let wav: Blob;
    try {
      wav = (await blobToWavBlob(captured.blob)).wav;
    } catch {
      throw new Error("This take could not be decoded for melody extraction. Try a WAV file.");
    }

    let result;
    try {
      result = await api.extractMidi(wav, "hum.wav", opened.melody?.tuning.reference_hz ?? 440);
    } catch (error) {
      throw new Error(error instanceof ApiError ? error.message : "Melody extraction failed.");
    }

    if (result.notes.length === 0) {
      throw new Error("No pitched notes were detected in this take. Try a clearer hum with less silence.");
    }

    const current = currentSession();
    if (leadMidiTrack(current)?.id !== lead.id) throw new Error("The Lead track changed during extraction. Try again.");
    const melodyState = {
      takeId: current.takes.find((take) => take.name === captured.name)?.id ?? current.takes[0]?.id ?? null,
      originalNotes: result.notes,
      correctedNotes: null,
      analysis: result.analysis ?? null,
      key: null,
      tuning: {
        ...DEFAULT_TUNING,
        ...(current.melody?.tuning ?? {}),
        tempo_bpm: current.tempoBpm,
        reference_hz: current.melody?.tuning.reference_hz ?? 440,
      },
      applied: "original" as const,
    };

    const existing = current.notesByTrack[lead.id] ?? [];
    if (existing.length > 0) {
      const confirmed = window.confirm(
        `Lead already has ${existing.length} MIDI note${existing.length === 1 ? "" : "s"}. Replace them with the extracted melody?`,
      );
      if (!confirmed) {
        const kept = { ...current, melody: { ...melodyState, applied: null } };
        commit(kept);
        return "Extraction finished. Existing Lead notes were kept. Open Music Studio → Melody to compare or apply notes.";
      }
    }

    const midiNotes = extractedNotesToMidi(result.notes, current.tempoBpm);
    if (midiNotes.length !== result.notes.length) {
      throw new Error("Extracted notes could not be placed on the Lead track.");
    }

    const next = { ...applyExtractedMelody(current, midiNotes), melody: melodyState };
    commit(next);
    const confidence =
      result.analysis?.average_pitch_confidence == null
        ? ""
        : ` Mean pitch confidence ${result.analysis.average_pitch_confidence.toFixed(2)}.`;
    return `Wrote ${midiNotes.length} original note${midiNotes.length === 1 ? "" : "s"} to Lead.${confidence} Open Music Studio to preview, compare, or correct the melody. Original audio remains on Vocal / Hum.`;
  }

  return (
    <>
      {syncError ? (
        <p className="mx-auto mb-4 max-w-5xl rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-sm text-red-200" role="alert">
          {syncError}
        </p>
      ) : null}
      {blocked ? null : <RecordDeck
        takes={session?.takes}
        projectId={session?.projectId}
        onTake={(take) => handleTake(take)}
        onExtractMelody={handleExtractMelody}
        onDeleteTake={async (takeId) => {
          const current = currentSession();
          await deleteTakeFromSession(current, takeId, isTakeReferencedElsewhere(current.projectId, takeId, Boolean(tabRef.current?.detached)));
          const latest = currentSession();
          commit({ ...latest, takes: latest.takes.filter((take) => take.id !== takeId) });
        }}
      />}
    </>
  );
}
