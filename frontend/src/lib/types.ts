export type Track = {
  id: string;
  name: string;
  instrument_id: string;
  created_at: string;
};

export type Project = {
  id: string;
  name: string;
  description: string | null;
  tempo_bpm: number;
  status: string;
  created_at: string;
  updated_at: string;
  tracks: Track[];
};

export type Instrument = {
  id: string;
  name: string;
  family: string;
  description: string;
  synthesis: string;
};

export type AppSettings = {
  processing_mode: "local" | "cloud" | "hybrid";
  default_tempo_bpm: number;
  sample_rate: number;
};

export type Health = {
  status: string;
  service: string;
  version: string;
  environment: string;
};

export type Ready = {
  status: string;
  database: string;
  redis: string;
  celery_broker: string;
};

export type ExtractedMidiNote = {
  note: number;
  name: string;
  start: number;
  duration: number;
  velocity: number;
  confidence: number;
};

export type ExtractMidiResponse = {
  status: string;
  sample_rate: number;
  original_sample_rate: number;
  duration: number;
  algorithm: string;
  note_count: number;
  notes: ExtractedMidiNote[];
};
