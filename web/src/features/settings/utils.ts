import { ApiClientError, type ApiSchemas } from "@/lib/api";

export type SecretListResponseDTO = ApiSchemas["SecretListResponseDTO"];
export type SecretSummaryDTO = ApiSchemas["SecretSummaryDTO"];
export type VaultHealthDTO = ApiSchemas["VaultHealthDTO"];
export type SecretPutRequest = ApiSchemas["SecretPutRequest"];
export type SecretPutResponse = ApiSchemas["SecretPutResponse"];
export type SecretBulkEnvRequest = ApiSchemas["SecretBulkEnvRequest"];
export type SecretBulkEnvResponse = ApiSchemas["SecretBulkEnvResponse"];
export type SecretDeleteResponse = ApiSchemas["SecretDeleteResponse"];

export type SettingsResponseDTO = ApiSchemas["SettingsResponseDTO"];
export type SettingsPatchRequest = ApiSchemas["SettingsPatchRequest"];

export type AuthStatusResponse = ApiSchemas["AuthStatusResponse"];
export type AdminPasswordSetRequest = ApiSchemas["AdminPasswordSetRequest"];
export type AdminPasswordSetResponse = ApiSchemas["AdminPasswordSetResponse"];
export type AdminPasswordClearRequest = ApiSchemas["AdminPasswordClearRequest"];
export type AdminPasswordClearResponse = ApiSchemas["AdminPasswordClearResponse"];

export type BackupImportRequest = ApiSchemas["BackupImportRequest"];
export type BackupImportResponse = ApiSchemas["BackupImportResponse"];

export interface DotenvPreview {
  validNames: string[];
  invalidLines: number;
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseDotenvPreview(text: string): DotenvPreview {
  const validNames: string[] = [];
  let invalidLines = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const withoutExport = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;

    const eqIdx = withoutExport.indexOf("=");
    if (eqIdx <= 0) {
      invalidLines += 1;
      continue;
    }
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      invalidLines += 1;
      continue;
    }
    validNames.push(key);
  }

  return { validNames, invalidLines };
}

export function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    if (err.status === 429 || err.code === "RATE_LIMITED") {
      const retryAfter = err.details.retry_after_s;
      if (typeof retryAfter === "number" && retryAfter > 0) {
        return `Rate limited: ${err.message} (retry in ${Math.ceil(retryAfter)}s)`;
      }
      return `Rate limited: ${err.message}`;
    }
    return err.message || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

export async function downloadBackupFromApi(
  url: string,
  fallbackFilename: string
): Promise<void> {
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new ApiClientError(
      response.status,
      `HTTP_${response.status}`,
      text || `Download failed with status ${response.status}`
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ?? fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface StudioPreferences {
  active_model_preset: string;
  preset_base_urls: Record<string, string>;
  include_non_english_skills: boolean;
  default_domain_pack: string;
  enabled_domain_packs?: string[];
  fields_onboarding_completed?: boolean;
  allow_remote_job_exec?: boolean;
  allowed_data_roots?: string[];
}

export interface ModelPresetSnippets {
  base_url: string;
  env_export: string;
  opencode_provider: string;
}

export interface ModelPresetItem {
  id: string;
  label: string;
  tier: string;
  status?: "available" | "coming_soon";
  interest_tier?: "zdr" | "hipaa_baa" | "standard";
  interest_requested?: boolean;
  allowed_data_tiers: string[];
  base_url: string;
  default_base_url: string;
  active: boolean;
  notes: string;
  snippets: ModelPresetSnippets;
  agent_prompt: string;
}

export interface ModelPresetsResponse {
  active_preset_id: string;
  presets: ModelPresetItem[];
  snippets: Record<string, string>;
  preferences: StudioPreferences;
}

export interface InterestResponse {
  tier: string;
  requested_air_tiers: string[];
  already_requested: boolean;
  telemetry_event_queued: boolean;
  telemetry_active: boolean;
}

export interface RestoreResponse {
  restored: boolean;
  rollback_backup?: string | null;
  note?: string;
}

export const MODEL_DISPLAY_NAMES: Record<string, string> = {
  byok: "Your own key",
  "local-ollama": "A model on this computer",
};

export const MODEL_DESCRIPTIONS: Record<string, string> = {
  byok: "OpenAI, Anthropic, Google or OpenRouter, with your key in the agent.",
  "local-ollama": "For example Ollama or vLLM. Nothing leaves this computer.",
};

export const PLANNED_MODEL_NAMES: Record<string, string> = {
  "samosa-air-zdr": "Samosa AI without data retention",
  "samosa-air-hipaa-baa": "Samosa AI with a HIPAA contract",
};

export function dataTierSentence(tiers: string[]): string {
  if (tiers.includes("restricted-phi")) return "For all data, also patient data.";
  if (tiers.includes("deidentified")) return "For public and de-identified data.";
  return "For public data only.";
}

export interface ChoiceOption {
  value: string;
  name: string;
  note?: string;
}

export const DOMAIN_PACK_FALLBACK_OPTIONS = [
  { value: "biomedical-engineering", label: "Biomedical Engineering & Clinical AI" },
  { value: "mathematics", label: "Mathematics & Computational Theory" },
  { value: "computer-science-ai", label: "Computer Science & AI/ML" },
  { value: "physics-and-engineering", label: "Physics & Applied Engineering" },
  { value: "general", label: "General Research" },
];

export const USAGE_SENT_ITEMS = [
  "That the studio was started, on which kind of system, and if other devices may open it",
  "Which part failed when something fails, without paths or details",
  "Which agent program is connected, for example Claude Code",
  "Your research field, the steps of a project and how gates were decided",
  "The kind of data (public, de-identified, patient data) and rough counts",
  "That you want a planned endpoint, when you press that button",
];

export interface ImportSource {
  content: string;
  format: BackupImportRequest["format"];
  name: string;
}

export function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === "string" ? reader.result : "");
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error("Could not read the file."));
    };
    reader.readAsText(file);
  });
}

export function isLocalAddress(value: string): boolean {
  try {
    const host = new URL(value).hostname;
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return value.includes("127.0.0.1") || value.includes("localhost");
  }
}

export function pageIsOnOtherHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return !(
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]"
  );
}

export type ImportFormat = BackupImportRequest["format"];
export type ImportMode = BackupImportRequest["mode"];
export type CollisionPolicy = BackupImportRequest["collision_policy"];
export type SnippetFormat = "env" | "opencode";
