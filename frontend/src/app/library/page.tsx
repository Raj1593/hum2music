"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { ApiError, api } from "@/lib/api";
import { studioEngine } from "@/lib/engine";
import { isSampledPiano } from "@/lib/instruments/catalog";
import { writePendingInstrument } from "@/lib/session-store";
import type { Instrument } from "@/lib/types";

export default function LibraryPage() {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [piano, setPiano] = useState<{ label: string; failed: boolean } | null>(null);
  const router = useRouter();

  useEffect(() => {
    const update = () => {
      const { status } = studioEngine.pianoProgress();
      setPiano(status === "idle" ? null : { label: studioEngine.pianoProgressLabel(), failed: status === "partial" || status === "fallback" });
    };
    update();
    return studioEngine.subscribePiano(update);
  }, []);

  useEffect(() => {
    api
      .listInstruments()
      .then((list) => {
        setInstruments(list);
        setSelectedId(list[0]?.id ?? null);
      })
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : "Failed to load catalog");
      });
  }, []);

  const families = useMemo(() => ["all", ...Array.from(new Set(instruments.map((item) => item.family)))], [instruments]);

  const filtered = instruments.filter((instrument) => {
    const matchesFamily = family === "all" || instrument.family === family;
    const haystack = `${instrument.name} ${instrument.family} ${instrument.description}`.toLowerCase();
    return matchesFamily && haystack.includes(query.trim().toLowerCase());
  });

  const selected = filtered.find((instrument) => instrument.id === selectedId) ?? filtered[0] ?? null;

  return (
    <div className="mx-auto max-w-6xl">
      <h2 className="text-3xl font-semibold tracking-tight">Instrument Library</h2>
      <p className="mt-2 max-w-2xl text-sm text-zinc-400">
        Catalog metadata from the API. Grand Piano uses bundled multi-velocity samples. Other listed instruments still use oscillator or noise preview. Indian and additional Western instruments are planned, not implemented.
      </p>

      <div className="mt-6 flex flex-col gap-3 md:flex-row">
        <label className="flex-1 text-sm text-zinc-300">
          Search
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Piano, bass, sax…"
            className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2"
          />
        </label>
        <label className="text-sm text-zinc-300 md:w-56">
          Family
          <select
            value={family}
            onChange={(event) => setFamily(event.target.value)}
            className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2"
          >
            {families.map((item) => (
              <option key={item} value={item}>
                {item === "all" ? "All families" : item}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? (
        <p className="mt-4 text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}

      <div className="mt-6 grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <ul className="grid gap-3 sm:grid-cols-2">
          {filtered.map((instrument) => (
            <li key={instrument.id}>
              <button
                type="button"
                onClick={() => setSelectedId(instrument.id)}
                className={`w-full rounded-xl border p-4 text-left transition ${
                  selected?.id === instrument.id
                    ? "border-amber-500/60 bg-amber-500/10"
                    : "border-zinc-800 bg-studio-panel hover:border-zinc-600"
                }`}
              >
                <Badge>{instrument.family}</Badge>
                <h3 className="mt-2 text-lg font-medium">{instrument.name}</h3>
                <p className="mt-2 text-sm text-zinc-400">{instrument.description}</p>
              </button>
            </li>
          ))}
        </ul>
        <Panel className="h-fit p-5">
          {selected ? (
            <>
              <p className="text-[11px] uppercase tracking-[0.18em] text-amber-400/80">{selected.family}</p>
              <h3 className="mt-1 text-xl font-semibold">{selected.name}</h3>
              <p className="mt-3 text-sm leading-6 text-zinc-400">{selected.description}</p>
              <dl className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-zinc-500">Catalog id</dt>
                  <dd className="font-mono text-zinc-200">{selected.id}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-zinc-500">Synthesis</dt>
                  <dd className="text-right text-zinc-200">{selected.synthesis}</dd>
                </div>
              </dl>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    setPreviewError(null);
                    void studioEngine.previewInstrument(selected.id).catch((err: unknown) => {
                      setPreviewError(err instanceof Error ? err.message : "Preview failed");
                    });
                  }}
                >
                  Preview
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    writePendingInstrument(selected.id);
                    router.push("/studio");
                  }}
                >
                  Assign to selected track
                </Button>
              </div>
              {previewError ? <p className="mt-2 text-xs text-red-400">{previewError}</p> : null}
              {isSampledPiano(selected.id) ? (
                <div className="mt-4 space-y-2 text-xs text-zinc-500">
                  {piano ? (
                    <p className={piano.failed ? "text-amber-300" : "text-zinc-400"} aria-live="polite">
                      {piano.label}{" "}
                      {piano.failed ? (
                        <button type="button" className="underline" onClick={() => void studioEngine.retryPiano()}>
                          Retry loading
                        </button>
                      ) : null}
                    </p>
                  ) : null}
                  <p>
                    Samples: Salamander Grand Piano V3 by Alexander Holm,{" "}
                    <a className="underline" href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">
                      CC BY 3.0
                    </a>
                    . Trimmed, level-matched and converted to MP3.{" "}
                    <a className="underline" href="/samples/salamander-v1/LICENSE.txt" target="_blank" rel="noreferrer">
                      Details
                    </a>
                  </p>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-zinc-500">No instruments match this filter.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}
