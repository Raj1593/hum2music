import type {
  SampleHit,
  SampleLoadProgress,
  SampleLoadStatus,
  SampleManifest,
  SampleRequest,
  SampleZone,
  VelocityLayer,
} from "@/lib/instruments/types";

export type SampleBankOptions = {
  basePath: string;
  /** Upper bound for decoded audio held in memory. */
  memoryBudgetBytes?: number;
  concurrency?: number;
  timeoutMs?: number;
  retries?: number;
};

type Entry = { zone: SampleZone; layer: VelocityLayer; layerIndex: number };
type Decoded = { buffer: AudioBuffer; bytes: number; onset: number };

const CACHE_NAME = "hum2music-samples-v1";
const MAX_FALLBACK_SHIFT = 12;

export function clampVelocity(velocity: number): number {
  return Number.isFinite(velocity) ? Math.max(1, Math.min(127, Math.round(velocity))) : 96;
}

function isManifest(value: unknown): value is SampleManifest {
  const manifest = value as SampleManifest | null;
  return (
    !!manifest &&
    Array.isArray(manifest.layers) &&
    manifest.layers.length > 0 &&
    manifest.layers.every(
      (layer) =>
        Array.isArray(layer.samples) &&
        layer.samples.length > 0 &&
        layer.samples.every((zone) => typeof zone.file === "string" && Number.isFinite(zone.root)),
    )
  );
}

/** Skip silence that some MP3 decoders leave at the start of a file. */
function findOnset(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  const limit = Math.min(data.length, Math.floor(buffer.sampleRate * 0.1));
  for (let i = 0; i < limit; i += 1) {
    if (Math.abs(data[i]) > 0.0005) return Math.max(0, i / buffer.sampleRate - 0.003);
  }
  return 0;
}

export class SampleBank {
  manifest: SampleManifest | null = null;
  private manifestPromise: Promise<SampleManifest> | null = null;
  private manifestError: string | null = null;
  private decoded = new Map<string, Decoded>();
  private pending = new Map<string, Promise<void>>();
  private failed = new Map<string, string>();
  private wanted = new Set<string>();
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private queue: (() => void)[] = [];
  private running = 0;
  private bytes = 0;
  private decoder: BaseAudioContext | null = null;
  private cache: Promise<Cache | null> | null = null;
  fetchCount = 0;

  constructor(private readonly options: SampleBankOptions) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.listeners.forEach((listener) => listener());
  }

  get memoryBytes(): number {
    return this.bytes;
  }

  progress(): SampleLoadProgress {
    let loaded = 0;
    let failed = 0;
    let reason = "";
    for (const file of this.wanted) {
      if (this.decoded.has(file)) loaded += 1;
      else if (this.failed.has(file)) {
        failed += 1;
        reason = this.failed.get(file) ?? "";
      }
    }
    const total = this.wanted.size;
    let status: SampleLoadStatus = "idle";
    let error: string | null = null;
    if (this.manifestError) {
      status = "fallback";
      error = `Instrument samples could not be loaded (${this.manifestError}). Using the fallback synth.`;
    } else if (this.manifestPromise && !this.manifest) {
      status = "loading";
    } else if (loaded + failed < total) {
      status = "loading";
    } else if (total > 0 && failed === 0) {
      status = "ready";
    } else if (failed > 0 && this.decoded.size === 0) {
      status = "fallback";
      error = `Instrument samples could not be loaded (${reason}). Using the fallback synth.`;
    } else if (failed > 0) {
      status = "partial";
      error = `${failed} of ${total} samples failed to load (${reason}). Nearby samples are used instead.`;
    }
    return { loaded, total, failed, status, error };
  }

  /** Load the samples these notes need. Samples already loaded or in flight are reused. */
  async load(requests: SampleRequest[], options: { retryFailed?: boolean } = {}): Promise<SampleLoadStatus> {
    if (this.manifestError && !options.retryFailed) return this.progress().status;
    try {
      await this.loadManifest();
    } catch {
      return this.progress().status;
    }
    const files = new Set<string>();
    for (const request of requests) {
      const entry = this.entryFor(request.pitch, request.velocity);
      if (entry) files.add(entry.zone.file);
    }
    this.wanted = files;
    const work: Promise<void>[] = [];
    for (const file of files) {
      const hit = this.decoded.get(file);
      if (hit) {
        this.touch(file, hit);
        continue;
      }
      if (this.failed.has(file)) {
        if (!options.retryFailed) continue;
        this.failed.delete(file);
      }
      work.push(this.loadFile(file));
    }
    this.emit();
    await Promise.all(work);
    return this.progress().status;
  }

  retry(requests: SampleRequest[]): Promise<SampleLoadStatus> {
    this.failed.clear();
    return this.load(requests, { retryFailed: true });
  }

  private loadManifest(): Promise<SampleManifest> {
    if (this.manifestPromise) return this.manifestPromise;
    this.manifestError = null;
    this.manifestPromise = (async () => {
      try {
        const response = await this.fetchWithTimeout(`${this.options.basePath}/manifest.json`, "no-cache");
        const manifest: unknown = await response.json();
        if (!isManifest(manifest)) throw new Error("invalid sample manifest");
        manifest.layers.forEach((layer, layerIndex) => {
          for (const zone of layer.samples) this.entries.set(zone.file, { zone, layer, layerIndex });
        });
        this.manifest = manifest;
        return manifest;
      } catch (error) {
        this.manifestPromise = null;
        this.manifestError = describe(error);
        this.emit();
        throw error;
      }
    })();
    this.emit();
    return this.manifestPromise;
  }

  private layerIndexFor(velocity: number): number {
    const layers = this.manifest?.layers ?? [];
    const value = clampVelocity(velocity);
    const index = layers.findIndex((layer) => value <= layer.maxVelocity);
    return index === -1 ? layers.length - 1 : index;
  }

  private entryFor(pitch: number, velocity: number): Entry | null {
    if (!this.manifest || !Number.isFinite(pitch)) return null;
    const layerIndex = this.layerIndexFor(velocity);
    const layer = this.manifest.layers[layerIndex];
    let zone = layer.samples.find((item) => pitch >= item.low && pitch <= item.high);
    if (!zone) {
      zone = layer.samples.reduce((best, item) => (Math.abs(item.root - pitch) < Math.abs(best.root - pitch) ? item : best));
    }
    return { zone, layer, layerIndex };
  }

  /** Find the sample for a note, falling back to the closest loaded layer and then the closest loaded pitch. */
  resolve(pitch: number, velocity = 96): (SampleHit & { onset: number }) | null {
    const exact = this.entryFor(pitch, velocity);
    if (!exact) return null;
    let chosen: Entry | null = this.decoded.has(exact.zone.file) ? exact : null;
    if (!chosen) {
      let best = Number.POSITIVE_INFINITY;
      for (const file of this.decoded.keys()) {
        const entry = this.entries.get(file);
        if (!entry) continue;
        const shift = Math.abs(entry.zone.root - pitch);
        if (shift > Math.max(MAX_FALLBACK_SHIFT, Math.abs(exact.zone.root - pitch))) continue;
        const cost = shift * 4 + Math.abs(entry.layerIndex - exact.layerIndex);
        if (cost < best) {
          best = cost;
          chosen = entry;
        }
      }
    }
    if (!chosen) return null;
    const decoded = this.decoded.get(chosen.zone.file);
    if (!decoded) return null;
    this.touch(chosen.zone.file, decoded);
    return {
      buffer: decoded.buffer,
      playbackRate: 2 ** ((pitch - chosen.zone.root + (chosen.zone.tuneCents || 0) / 100) / 12),
      makeupGain: 10 ** ((chosen.zone.gainDb || 0) / 20),
      layer: chosen.layer.id,
      root: chosen.zone.root,
      onset: decoded.onset,
    };
  }

  private touch(file: string, entry: Decoded): void {
    this.decoded.delete(file);
    this.decoded.set(file, entry);
  }

  private evict(): void {
    const budget = this.options.memoryBudgetBytes ?? 160 * 1024 * 1024;
    for (const [file, entry] of this.decoded) {
      if (this.bytes <= budget) return;
      if (this.wanted.has(file)) continue;
      // Voices still playing keep their own reference to the buffer.
      this.decoded.delete(file);
      this.bytes -= entry.bytes;
    }
  }

  private loadFile(file: string): Promise<void> {
    const existing = this.pending.get(file);
    if (existing) return existing;
    const work = this.limited(async () => {
      const attempts = 1 + (this.options.retries ?? 1);
      for (let attempt = 1; ; attempt += 1) {
        try {
          const buffer = await this.fetchAndDecode(file, attempt > 1);
          const bytes = buffer.length * buffer.numberOfChannels * 4;
          this.decoded.set(file, { buffer, bytes, onset: findOnset(buffer) });
          this.bytes += bytes;
          this.evict();
          return;
        } catch (error) {
          if (attempt >= attempts) {
            this.failed.set(file, describe(error));
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
      }
    }).finally(() => {
      this.pending.delete(file);
      this.emit();
    });
    this.pending.set(file, work);
    return work;
  }

  private async limited(task: () => Promise<void>): Promise<void> {
    if (this.running >= (this.options.concurrency ?? 6)) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      await task();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.running -= 1;
    }
  }

  private openCache(): Promise<Cache | null> {
    // The Cache API exists only in secure contexts.
    this.cache ??= typeof caches === "undefined" ? Promise.resolve(null) : caches.open(CACHE_NAME).catch(() => null);
    return this.cache;
  }

  private async fetchAndDecode(file: string, bypassCache: boolean): Promise<AudioBuffer> {
    const url = `${this.options.basePath}/${file}`;
    const cache = await this.openCache();
    const cached = bypassCache ? undefined : await cache?.match(url).catch(() => undefined);
    let data: ArrayBuffer;
    if (cached) {
      data = await cached.arrayBuffer();
    } else {
      this.fetchCount += 1;
      data = await this.fetchWithTimeout(url, bypassCache ? "reload" : "default", (response) => response.arrayBuffer());
    }
    // An offline context decodes without needing a user gesture.
    this.decoder ??= new OfflineAudioContext(2, 1, 48000);
    let buffer: AudioBuffer;
    try {
      buffer = await this.decoder.decodeAudioData(data.slice(0));
    } catch {
      throw new Error("unreadable audio file");
    }
    if (cache && !cached) {
      void cache.put(url, new Response(data, { headers: { "content-type": "audio/mpeg" } })).catch(() => undefined);
    }
    return buffer;
  }

  private fetchWithTimeout(url: string, cache: RequestCache): Promise<{ json: () => Promise<unknown> }>;
  private fetchWithTimeout<T>(url: string, cache: RequestCache, read: (response: Response) => Promise<T>): Promise<T>;
  private async fetchWithTimeout<T>(url: string, cache: RequestCache, read?: (response: Response) => Promise<T>): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 20000);
    try {
      const response = await fetch(url, { cache, signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (read) return await read(response);
      const body: unknown = await response.json();
      return { json: async () => body };
    } catch (error) {
      if (controller.signal.aborted) throw new Error("request timed out");
      if (error instanceof TypeError) throw new Error("network error");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "unknown error";
}
