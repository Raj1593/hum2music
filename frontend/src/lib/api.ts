import type { AppSettings, Health, Instrument, Project, Ready } from "./types";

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
    let detail = `Request failed (${response.status})`;
    let requestId: string | undefined;
    try {
      const body = (await response.json()) as { error?: string; request_id?: string };
      detail = body.error ?? detail;
      requestId = body.request_id;
    } catch {
      /* ignore non-JSON */
    }
    throw new ApiError(detail, response.status, requestId);
  }

  return (await response.json()) as T;
}

export const api = {
  health: () => request<Health>("/health"),
  ready: () => request<Ready>("/ready"),
  listProjects: () => request<Project[]>("/api/v1/projects"),
  createProject: (payload: { name: string; description?: string; tempo_bpm: number }) =>
    request<Project>("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getProject: (id: string) => request<Project>(`/api/v1/projects/${id}`),
  listInstruments: () => request<Instrument[]>("/api/v1/instruments"),
  getSettings: () => request<AppSettings>("/api/v1/settings"),
  updateSettings: (payload: Partial<AppSettings>) =>
    request<AppSettings>("/api/v1/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
};

export { API_URL };
