"use client";

import { useEffect, useMemo, useState } from "react";
import { PianoRoll } from "@/components/studio/PianoRoll";
import { RecordDeck } from "@/components/studio/RecordDeck";
import { Timeline } from "@/components/studio/Timeline";
import { TrackList } from "@/components/studio/TrackList";
import { TransportBar } from "@/components/studio/TransportBar";
import { ApiError, api } from "@/lib/api";
import { defaultTracks, seedNotes, STEPS_PER_BEAT, TOTAL_STEPS, type MidiNote, type StudioTrack } from "@/lib/studio";
import type { Project } from "@/lib/types";

type Dock = "piano" | "record";

type Props = {
  projectId?: string;
};

export function StudioWorkspace({ projectId }: Props) {
  const [project, setProject] = useState<Project | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tracks, setTracks] = useState<StudioTrack[]>(defaultTracks);
  const [selectedId, setSelectedId] = useState("t1");
  const [notes, setNotes] = useState<MidiNote[]>(seedNotes);
  const [playing, setPlaying] = useState(false);
  const [looping, setLooping] = useState(true);
  const [tempoBpm, setTempoBpm] = useState(120);
  const [playhead, setPlayhead] = useState(0);
  const [dock, setDock] = useState<Dock>("piano");

  useEffect(() => {
    if (!projectId) return;
    api
      .getProject(projectId)
      .then((next) => {
        setProject(next);
        setTempoBpm(next.tempo_bpm);
        if (next.tracks.length > 0) {
          setTracks((current) =>
            current.map((track, index) => {
              const remote = next.tracks[index];
              if (!remote) return track;
              return { ...track, name: remote.name, instrumentId: remote.instrument_id };
            }),
          );
        }
        setLoadError(null);
      })
      .catch((error: unknown) => {
        setLoadError(error instanceof ApiError ? error.message : "Could not load project");
      });
  }, [projectId]);

  useEffect(() => {
    if (!playing) return;
    const msPerStep = (60 / tempoBpm / STEPS_PER_BEAT) * 1000;
    const timer = window.setInterval(() => {
      setPlayhead((current) => {
        const next = current + 1;
        if (next >= TOTAL_STEPS) return looping ? 0 : TOTAL_STEPS - 1;
        return next;
      });
    }, msPerStep);
    return () => window.clearInterval(timer);
  }, [playing, tempoBpm, looping]);

  useEffect(() => {
    if (!playing || looping) return;
    if (playhead >= TOTAL_STEPS - 1) setPlaying(false);
  }, [playhead, playing, looping]);

  const projectName = useMemo(() => project?.name ?? "Untitled session", [project]);

  function toggleTrack(id: string, key: "muted" | "solo" | "armed") {
    setTracks((current) => current.map((track) => (track.id === id ? { ...track, [key]: !track[key] } : track)));
  }

  return (
    <div className="flex h-[calc(100vh-7.5rem)] min-h-[640px] flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#090a0d] md:h-[calc(100vh-5.5rem)]">
      <TransportBar
        playing={playing}
        looping={looping}
        tempoBpm={tempoBpm}
        playhead={playhead}
        projectName={projectName}
        onPlayToggle={() => setPlaying((value) => !value)}
        onStop={() => {
          setPlaying(false);
          setPlayhead(0);
        }}
        onLoopToggle={() => setLooping((value) => !value)}
        onTempoChange={(bpm) => setTempoBpm(Math.min(240, Math.max(40, bpm || 40)))}
      />
      {loadError ? <p className="border-b border-red-900/50 bg-red-950/40 px-3 py-2 text-sm text-red-200">{loadError}</p> : null}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)]">
        <div className="hidden min-h-0 md:block">
          <TrackList
            tracks={tracks}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onToggle={toggleTrack}
            onVolume={(id, volume) =>
              setTracks((current) => current.map((track) => (track.id === id ? { ...track, volume } : track)))
            }
          />
        </div>
        <Timeline tracks={tracks} selectedId={selectedId} playhead={playhead} onSelect={setSelectedId} onSeek={setPlayhead} />
      </div>
      <div className="border-t border-zinc-800">
        <div className="flex gap-1 bg-[#101218] px-2 py-1" role="tablist" aria-label="Studio docks">
          <DockTab active={dock === "piano"} onClick={() => setDock("piano")}>
            Piano roll
          </DockTab>
          <DockTab active={dock === "record"} onClick={() => setDock("record")}>
            Record
          </DockTab>
        </div>
        <div className="h-[260px] overflow-auto">
          {dock === "piano" ? <PianoRoll notes={notes} playhead={playhead} onChange={setNotes} /> : <RecordDeck compact />}
        </div>
      </div>
    </div>
  );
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
