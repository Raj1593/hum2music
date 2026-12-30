"use client";

import { useEffect, useState } from "react";
import { RecordDeck, type CapturedTake } from "@/components/studio/RecordDeck";
import { ApiError, api } from "@/lib/api";
import { blobToWavBlob } from "@/lib/audio";
import {
  DEFAULT_TUNING,
  applyExtractedMelody,
  attachTakeToSession,
  deleteTakeFromSession,
  extractedNotesToMidi,
  leadMidiTrack,
  loadActiveSession,
  saveSession,
  type StudioSession,
} from "@/lib/session-store";

export default function RecordPage() {
  const [session, setSession] = useState<StudioSession | null>(null);

  useEffect(() => {
    const stored = loadActiveSession();
    saveSession(stored);
    setSession(stored);
  }, []);

  async function handleTake(captured: CapturedTake) {
    const current = loadActiveSession();
    const next = await attachTakeToSession(current, captured, 0);
    saveSession(next);
    setSession(next);
    return next.takes[0]?.id;
  }

  async function handleExtractMelody(captured: CapturedTake): Promise<string> {
    const current = loadActiveSession();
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

    let result;
    try {
      result = await api.extractMidi(wav, "hum.wav", current.melody?.tuning.reference_hz ?? 440);
    } catch (error) {
      throw new Error(error instanceof ApiError ? error.message : "Melody extraction failed.");
    }

    if (result.notes.length === 0) {
      throw new Error("No pitched notes were detected in this take. Try a clearer hum with less silence.");
    }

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
        saveSession(kept);
        setSession(kept);
        return "Extraction finished. Existing Lead notes were kept. Open Music Studio → Melody to compare or apply notes.";
      }
    }

    const midiNotes = extractedNotesToMidi(result.notes, current.tempoBpm);
    if (midiNotes.length === 0) {
      throw new Error("Detected notes fell outside the current 4-bar arrangement.");
    }

    const next = { ...applyExtractedMelody(current, midiNotes), melody: melodyState };
    saveSession(next);
    setSession(next);
    const confidence =
      result.analysis?.average_pitch_confidence == null
        ? ""
        : ` Mean pitch confidence ${result.analysis.average_pitch_confidence.toFixed(2)}.`;
    return `Wrote ${midiNotes.length} original note${midiNotes.length === 1 ? "" : "s"} to Lead.${confidence} Open Music Studio to preview, compare, or correct the melody. Original audio remains on Vocal / Hum.`;
  }

  return (
    <RecordDeck
      takes={session?.takes}
      onTake={(take) => handleTake(take)}
      onExtractMelody={handleExtractMelody}
      onDeleteTake={async (takeId) => {
        const current = loadActiveSession();
        const next = await deleteTakeFromSession(current, takeId);
        saveSession(next);
        setSession(next);
      }}
    />
  );
}
