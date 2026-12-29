"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CreateProjectModal } from "@/components/CreateProjectModal";
import { ApiError, api } from "@/lib/api";
import type { Health, Project, Ready } from "@/lib/types";

export default function DashboardPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [projectList, healthStatus, readyStatus] = await Promise.all([
        api.listProjects(),
        api.health(),
        api.ready(),
      ]);
      setProjects(projectList);
      setHealth(healthStatus);
      setReady(readyStatus);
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
      await api.createProject(payload);
      setModalOpen(false);
      await refresh();
    } catch (error) {
      setCreateError(error instanceof ApiError ? error.message : "Create failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-3xl font-semibold tracking-tight">Control room</h2>
          <p className="mt-2 max-w-2xl text-sm text-zinc-400">
            HUM2MUSIC Phase 1 is the studio shell: projects, catalog, settings, and service health. Hum-to-instrument
            conversion is not implemented in this phase.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-400"
        >
          Create New Project
        </button>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <StatusChip label="API" value={health?.status ?? "offline"} ok={health?.status === "ok"} />
        <StatusChip label="PostgreSQL" value={ready?.database ?? "unknown"} ok={ready?.database === "ok"} />
        <StatusChip label="Redis" value={ready?.redis ?? "unknown"} ok={ready?.redis === "ok"} />
      </div>

      {loadError ? (
        <div className="mt-6 rounded-xl border border-red-900/60 bg-red-950/40 p-4 text-sm text-red-200">{loadError}</div>
      ) : null}

      <section className="mt-8">
        <h3 className="text-sm font-medium uppercase tracking-[0.2em] text-zinc-500">Recent Projects</h3>
        {projects.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-zinc-800 p-8 text-sm text-zinc-500">
            No sessions yet. Create a project to persist it in PostgreSQL.
          </p>
        ) : (
          <ul className="mt-4 grid gap-3 md:grid-cols-2">
            {projects.map((project) => (
              <li
                key={project.id}
                className="rounded-xl border border-zinc-800 bg-studio-panel p-4 transition hover:border-amber-500/40"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h4 className="font-medium">{project.name}</h4>
                    <p className="mt-1 text-sm text-zinc-500">{project.description || "No description"}</p>
                  </div>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] uppercase tracking-wide text-zinc-400">
                    {project.status}
                  </span>
                </div>
                <p className="mt-3 text-xs text-zinc-500">
                  {project.tempo_bpm} BPM · {project.tracks.length} track{project.tracks.length === 1 ? "" : "s"}
                </p>
                <Link href="/studio" className="mt-3 inline-block text-sm text-amber-400 hover:text-amber-300">
                  Open in studio →
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-10 grid gap-4 md:grid-cols-3">
        <ActionCard href="/studio" title="Open Music Studio" body="Multitrack canvas placeholder. Audio engine arrives in Phase 2." />
        <ActionCard href="/library" title="Instrument Library" body="SoundFont-backed catalog metadata. No synthesis in Phase 1." />
        <ActionCard href="/settings" title="Settings" body="Hybrid processing mode, default tempo, and sample rate." />
      </section>

      <CreateProjectModal
        open={modalOpen}
        busy={busy}
        error={createError}
        onClose={() => setModalOpen(false)}
        onCreate={handleCreate}
      />
    </div>
  );
}

function StatusChip({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-studio-panel px-4 py-3">
      <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">{label}</p>
      <p className={`mt-1 text-sm font-medium ${ok ? "text-emerald-400" : "text-amber-300"}`}>{value}</p>
    </div>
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
