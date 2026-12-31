"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CreateProjectModal } from "@/components/CreateProjectModal";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { ApiError, api } from "@/lib/api";
import { newProjectCreatePayload, resolveDefaultTempo } from "@/lib/session-store";
import type { Health, Project, Ready } from "@/lib/types";

export default function DashboardPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [defaultTempo, setDefaultTempo] = useState(120);

  const refresh = useCallback(async () => {
    try {
      const [projectList, healthStatus, readyStatus, settings] = await Promise.all([
        api.listProjects(),
        api.health(),
        api.ready(),
        api.getSettings().catch(() => null),
      ]);
      setProjects(projectList);
      setHealth(healthStatus);
      setReady(readyStatus);
      setDefaultTempo(resolveDefaultTempo(settings?.default_tempo_bpm));
      setLoadError(null);
    } catch (error) {
      const message = error instanceof ApiError ? error.message : "Cannot reach the API. Start the backend.";
      setLoadError(message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleCreate(payload: { name: string; description?: string; tempo_bpm: number }) {
    setBusy(true);
    setCreateError(null);
    try {
      const created = await api.createProject(newProjectCreatePayload(payload));
      setModalOpen(false);
      await refresh();
      window.location.href = `/studio?project=${created.id}`;
    } catch (error) {
      setCreateError(error instanceof ApiError ? error.message : "Create failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-[linear-gradient(135deg,#16181f_0%,#0d0e12_55%,#1a1408_100%)] p-6 md:p-8">
        <p className="text-[11px] uppercase tracking-[0.28em] text-amber-400/80">Control room</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">HUM2MUSIC studio</h2>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-zinc-400">
          Arrange sessions, sketch MIDI, capture a hum, and extract the melody onto the Lead track.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Button onClick={() => setModalOpen(true)}>Create New Project</Button>
          <Link href="/studio" className="inline-flex items-center rounded-md border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-800">
            Open Music Studio
          </Link>
          <Link href="/record" className="inline-flex items-center rounded-md border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-800">
            Record a take
          </Link>
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <StatusChip label="API" value={health?.status ?? "offline"} ok={health?.status === "ok"} />
        <StatusChip label="PostgreSQL" value={ready?.database ?? "unknown"} ok={ready?.database === "ok"} />
        <StatusChip label="Redis" value={ready?.redis ?? "unknown"} ok={ready?.redis === "ok"} />
      </div>

      {loadError ? (
        <div className="mt-6 rounded-xl border border-red-900/60 bg-red-950/40 p-4 text-sm text-red-200" role="alert">
          {loadError}
        </div>
      ) : null}

      <section className="mt-8">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium uppercase tracking-[0.2em] text-zinc-500">Recent Projects</h3>
          <button type="button" onClick={() => void refresh()} className="text-xs text-amber-400 hover:text-amber-300">
            Refresh
          </button>
        </div>
        {projects.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-zinc-800 p-8 text-sm text-zinc-500">
            No sessions yet. Create a project to persist it in PostgreSQL.
          </p>
        ) : (
          <ul className="mt-4 grid gap-3 md:grid-cols-2">
            {projects.map((project) => (
              <li key={project.id}>
                <Panel className="p-4 transition hover:border-amber-500/40">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="font-medium">{project.name}</h4>
                      <p className="mt-1 text-sm text-zinc-500">{project.description || "No description"}</p>
                    </div>
                    <Badge>{project.status}</Badge>
                  </div>
                  <p className="mt-3 text-xs text-zinc-500">
                    {project.tempo_bpm} BPM · {project.tracks.length} track{project.tracks.length === 1 ? "" : "s"}
                    {project.has_session ? " · Saved session" : " · No saved session yet"}
                  </p>
                  <Link href={`/studio?project=${project.id}`} className="mt-3 inline-block text-sm text-amber-400 hover:text-amber-300">
                    Load project →
                  </Link>
                </Panel>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-10 grid gap-4 md:grid-cols-3">
        <ActionCard href="/studio" title="Multitrack workspace" body="Timeline, track headers, mute/solo, and a visual playhead." />
        <ActionCard href="/library" title="Instrument Library" body="Browse the SoundFont catalog served by the API." />
        <ActionCard href="/settings" title="Audio Settings" body="Sample rate, tempo, processing mode, and local device prefs." />
      </section>

      <CreateProjectModal
        open={modalOpen}
        busy={busy}
        error={createError}
        defaultTempo={defaultTempo}
        onClose={() => setModalOpen(false)}
        onCreate={handleCreate}
      />
    </div>
  );
}

function StatusChip({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <Panel className="px-4 py-3">
      <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">{label}</p>
      <p className={`mt-1 text-sm font-medium ${ok ? "text-emerald-400" : "text-amber-300"}`}>{value}</p>
    </Panel>
  );
}

function ActionCard({ href, title, body }: { href: string; title: string; body: string }) {
  return (
    <Link href={href} className="rounded-xl border border-zinc-800 bg-studio-panel p-5 hover:border-amber-500/40">
      <h3 className="font-medium">{title}</h3>
      <p className="mt-2 text-sm text-zinc-500">{body}</p>
    </Link>
  );
}
