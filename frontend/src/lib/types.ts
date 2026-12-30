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
  session?: Record<string, unknown> | null;
  has_session?: boolean;
};

export type ProjectTrackSave = {
  name: string;
  instrument_id: string;
};

export type ProjectSavePayload = {
  name?: string;
  description?: string | null;
  tempo_bpm?: number;
  tracks?: ProjectTrackSave[];
  session?: Record<string, unknown> | null;
  expected_updated_at?: string;
  required_take_ids?: string[];
  prune_takes?: boolean;
};

export type ProjectSaveAsPayload = {
  name: string;
  tempo_bpm: number;
  tracks: ProjectTrackSave[];
  session: Record<string, unknown>;
  source_project_id: string | null;
  request_id: string;
};

export type StoredTake = {
  project_id: string;
  take_id: string;
  track_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  meta: Record<string, unknown>;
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
  midi_float?: number | null;
  cents_offset?: number | null;
  uncertain?: boolean;
  original_note?: number | null;
};

export type UncertainSection = {
  start: number;
  end: number;
  reason: string;
};

export type MelodyAnalysis = {
  duration: number;
  pitch_min_hz: number | null;
  pitch_max_hz: number | null;
  pitch_min_note: string | null;
  pitch_max_note: string | null;
  note_count: number;
  average_pitch_confidence: number | null;
  average_pitch_confidence_definition: string;
  unvoiced_ratio: number;
  voiced_ratio: number;
  uncertain_note_count: number;
  uncertain_sections: UncertainSection[];
  reference_hz: number;
  processing_status: string;
  algorithm: string;
};

export type ExtractMidiResponse = {
  status: string;
  sample_rate: number;
  original_sample_rate: number;
  duration: number;
  algorithm: string;
  note_count: number;
  notes: ExtractedMidiNote[];
  analysis?: MelodyAnalysis | null;
  reference_hz?: number;
};

export type KeyEstimate = {
  tonic: string | null;
  mode: string | null;
  label: string | null;
  confidence: number;
  accepted: boolean;
};

export type TuningOptions = {
  reference_hz: number;
  apply_pitch_correction: boolean;
  apply_scale_correction: boolean;
  correction_strength: number;
  quantize: boolean;
  quantize_resolution: "bar" | "half" | "quarter" | "eighth" | "sixteenth" | "off";
  tempo_bpm: number;
  preserve_expression: boolean;
  key_label: string | null;
};

export type TuneMelodyResponse = {
  original_notes: ExtractedMidiNote[];
  corrected_notes: ExtractedMidiNote[];
  key: KeyEstimate;
  applied: boolean;
  reference_hz: number;
};
