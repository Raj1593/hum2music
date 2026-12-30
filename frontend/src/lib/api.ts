import type {
  AppSettings,
  ExtractMidiResponse,
  ExtractedMidiNote,
  Health,
  Instrument,
  Project,
  ProjectSavePayload,
  ProjectTrackSave,
  Ready,
  TuneMelodyResponse,
  TuningOptions,
} from "./types";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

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

async function upload<T>(path: string, body: FormData): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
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
