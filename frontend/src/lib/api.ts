import type {
  AppSettings,
  ExtractMidiResponse,
  ExtractedMidiNote,
  Health,
  Instrument,
  Project,
  ProjectSaveAsPayload,
  ProjectSavePayload,
  ProjectTrackSave,
  Ready,
  StoredTake,
  TuneMelodyResponse,
  TuningOptions,
} from "./types";

const CONFIGURED_API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

// On another computer "localhost" would point at that computer, so go through
// the same-origin proxy configured in next.config.ts.
function resolveApiUrl(): string {
  if (typeof window === "undefined" || isLoopback(window.location.hostname)) return CONFIGURED_API_URL;
  try {
    return isLoopback(new URL(CONFIGURED_API_URL).hostname) ? "/backend" : CONFIGURED_API_URL;
  } catch {
    return CONFIGURED_API_URL;
  }
}

const API_URL = resolveApiUrl();

function takePath(projectId: string, takeId?: string): string {
  const base = `/api/v1/projects/${projectId}/takes`;
  return takeId === undefined ? base : `${base}/${encodeURIComponent(takeId)}`;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public requestId?: string,
  ) {
    super(message);
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let detail = `Request failed (${response.status})`;
  let requestId: string | undefined;
  try {
    const body = (await response.json()) as { error?: string; request_id?: string };
    detail = body.error ?? detail;
    requestId = body.request_id;
  } catch {
    /* ignore non-JSON */
  }
  return new ApiError(detail, response.status, requestId);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });

  if (!response.ok) {
    throw await parseError(response);
  }

  return (await response.json()) as T;
}

async function upload<T>(path: string, body: FormData, method = "POST"): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    body,
    cache: "no-store",
  });

  if (!response.ok) {
    throw await parseError(response);
  }

  return (await response.json()) as T;
}

export const api = {
  health: () => request<Health>("/health"),
  ready: () => request<Ready>("/ready"),
  listProjects: () => request<Project[]>("/api/v1/projects"),
  createProject: (payload: {
    name: string;
    description?: string;
    tempo_bpm: number;
    tracks?: ProjectTrackSave[];
    session?: Record<string, unknown> | null;
  }) =>
    request<Project>("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getProject: (id: string) => request<Project>(`/api/v1/projects/${id}`),
  saveProject: (id: string, payload: ProjectSavePayload) =>
    request<Project>(`/api/v1/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  saveAsProject: (payload: ProjectSaveAsPayload, files: Map<string, Blob>) => {
    const form = new FormData();
    form.append("payload", new Blob([JSON.stringify(payload)], { type: "application/json" }), "payload.json");
    files.forEach((blob, takeId) => form.append("files", blob, takeId));
    return upload<Project>("/api/v1/projects/save-as", form);
  },
  findSaveAsResult: async (requestId: string): Promise<Project | null> => {
    try {
      return await request<Project>(`/api/v1/projects/save-as/${requestId}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
  listTakes: (projectId: string) => request<StoredTake[]>(takePath(projectId)),
  uploadTake: (projectId: string, take: { id: string; name: string }, blob: Blob) => {
    const form = new FormData();
    form.append("file", blob, take.name || take.id);
    form.append("meta", JSON.stringify(take));
    return upload<StoredTake>(takePath(projectId, take.id), form, "PUT");
  },
  downloadTake: async (projectId: string, takeId: string): Promise<Blob | null> => {
    const response = await fetch(`${API_URL}${takePath(projectId, takeId)}/audio`, { cache: "no-store" });
    if (response.status === 404) return null;
    if (!response.ok) throw await parseError(response);
    return response.blob();
  },
  listInstruments: () => request<Instrument[]>("/api/v1/instruments"),
  getSettings: () => request<AppSettings>("/api/v1/settings"),
  updateSettings: (payload: Partial<AppSettings>) =>
    request<AppSettings>("/api/v1/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  extractMidi: (file: Blob, filename = "hum.wav", referenceHz = 440) => {
    const form = new FormData();
    form.append("file", file, filename);
    form.append("reference_hz", String(referenceHz));
    return upload<ExtractMidiResponse>("/api/v1/audio/extract-midi", form);
  },
  tuneMelody: (notes: ExtractedMidiNote[], options: TuningOptions) =>
    request<TuneMelodyResponse>("/api/v1/audio/tune-melody", {
      method: "POST",
      body: JSON.stringify({ notes, ...options }),
    }),
};

export { API_URL };
