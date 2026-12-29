export default function StudioPage() {
  return (
    <div className="mx-auto max-w-5xl">
      <h2 className="text-3xl font-semibold tracking-tight">Music Studio</h2>
      <p className="mt-2 text-sm text-zinc-400">
        Phase 1 ships the layout only. Web Audio, Tone.js, WaveSurfer, pitch detection, and FluidSynth are not wired yet.
      </p>
      <div className="mt-6 overflow-hidden rounded-2xl border border-zinc-800 bg-studio-panel">
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3 text-xs text-zinc-500">
          <span>Transport</span>
          <span>Stopped · 120 BPM · 4/4</span>
        </div>
        <div className="grid gap-2 p-4">
          {["Track 1 · Grand Piano", "Track 2 · Fingered Bass", "Track 3 · Drum Kit"].map((track) => (
            <div key={track} className="flex h-16 items-center rounded-lg border border-zinc-800 bg-zinc-950/60 px-4">
              <div className="w-48 text-sm text-zinc-300">{track}</div>
              <div className="h-8 flex-1 rounded bg-[repeating-linear-gradient(90deg,#18181b_0,#18181b_24px,#0a0a0a_24px,#0a0a0a_48px)]" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
