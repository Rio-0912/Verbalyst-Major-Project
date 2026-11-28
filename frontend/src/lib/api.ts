import { FusedSegment, ScoreBreakdown, SpeakerProfile } from "./analysis";

// Configure with VITE_API_URL in frontend/.env (defaults to the local backend).
export const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "http://localhost:8000";

export interface ProcessAudioResponse {
  status: string;
  source: string;
  analysis_id: string;
  filename: string;
  audio_url: string | null;
  language: string;
  language_probability: number;
  processing_time: number;
  total_pipeline_time: number;
  pipeline_version?: number;
  speaker_profile?: SpeakerProfile | null;
  fused: FusedSegment[];
}

export interface AnalysisSummary {
  _id: string;
  filename: string;
  created_at: string;
  audio_url: string | null;
  audio_duration?: number | null;
  language: string;
  processing_time: number;
  total_pipeline_time: number;
  pipeline_version?: number;
  scores?: ScoreBreakdown;
  metrics?: Record<string, number | null>;
  scoring_version?: number;
  user_rating?: number;
}

export interface AnalysisDetail extends AnalysisSummary {
  language_probability: number;
  speaker_profile?: SpeakerProfile | null;
  fused: FusedSegment[];
}

export interface HealthStatus {
  backend: string;
  ml_server: { reachable: boolean; model?: string; device?: string; pipeline_version?: number };
  cloudinary: boolean;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new Error(`Can't reach the Verbalyst backend at ${API_BASE}. Is it running?`);
  }
  if (!response.ok) {
    const errorData = await response.json().catch(() => null);
    throw new Error(errorData?.detail || `Server error: ${response.status}`);
  }
  return response.json();
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function processAudio(file: File, signal?: AbortSignal): Promise<ProcessAudioResponse> {
  const formData = new FormData();
  formData.append("file", file);
  return request("/api/process-audio", { method: "POST", body: formData, signal });
}

export const fetchAnalyses = () => request<AnalysisSummary[]>("/api/analyses");
export const fetchAnalysis = (id: string) => request<AnalysisDetail>(`/api/analyses/${id}`);
export const fetchHealth = () => request<HealthStatus>("/api/health");
export const deleteAnalysis = (id: string) => request<{ status: string }>(`/api/analyses/${id}`, { method: "DELETE" });

export const saveScores = (id: string, scores: ScoreBreakdown, metrics: Record<string, number | null>) =>
  request(`/api/analyses/${id}/scores`, json("PUT", { scores, metrics, scoring_version: 2 }));

export const saveFeedback = (id: string, rating: number, note?: string) =>
  request(`/api/analyses/${id}/feedback`, json("PUT", { rating, note }));

// ---- hand-off from Record → Report (same tab)

const STORAGE_KEY = "verbalyst_analysis_data";
const META_KEY = "verbalyst_analysis_meta";

export interface AnalysisMeta {
  analysis_id: string;
  filename: string;
  audio_url: string | null;
  language: string;
  processing_time: number;
  total_pipeline_time: number;
  speaker_profile?: SpeakerProfile | null;
}

export function storeAnalysisData(data: FusedSegment[], meta: AnalysisMeta): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    sessionStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    /* storage full or blocked; Report falls back to fetching by id */
  }
}

function read<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export const loadAnalysisData = () => read<FusedSegment[]>(STORAGE_KEY);
export const loadAnalysisMeta = () => read<AnalysisMeta>(META_KEY);

export function clearAnalysisData(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(META_KEY);
  } catch {
    /* ignore */
  }
}
