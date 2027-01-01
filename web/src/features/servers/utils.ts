import { ApiClientError, type ApiSchemas } from "@/lib/api";

export type UpstreamServerDTO = ApiSchemas["UpstreamServerDTO"];
export type UpstreamServerCreateRequest = ApiSchemas["UpstreamServerCreateRequest"];
export type UpstreamServerUpdateRequest = ApiSchemas["UpstreamServerUpdateRequest"];
export type UpstreamTransport = ApiSchemas["UpstreamTransport"];
export type UpstreamHealthState = ApiSchemas["UpstreamHealthState"];
export type SessionMode = ApiSchemas["SessionMode"];
export type StartupMode = ApiSchemas["StartupMode"];
export type RestartPolicy = ApiSchemas["RestartPolicy"];
export type ServerTestRequestDTO = ApiSchemas["ServerTestRequestDTO"];
export type ServerTestResponseDTO = ApiSchemas["ServerTestResponseDTO"];
export type TestStageDTO = ApiSchemas["TestStageDTO"];
export type SecretListResponseDTO = ApiSchemas["SecretListResponseDTO"];
export type SecretSummaryDTO = ApiSchemas["SecretSummaryDTO"];
export type SecretPutResponse = ApiSchemas["SecretPutResponse"];
export type UpstreamServerStderrResponse = ApiSchemas["UpstreamServerStderrResponse"];

/**
 * Tokenize a single-line stdio command string into argv tokens,
 * respecting single quotes, double quotes, and backslash escapes.
 */
export function tokenizeCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }

    if (ch === "\\" && !inSingle) {
      escaped = true;
      hasToken = true;
      continue;
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }

    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (escaped) {
    current += "\\";
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

export function splitCommandLine(input: string): {
  command: string;
  args: string[];
} {
  const tokens = tokenizeCommandLine(input.trim());
  if (tokens.length === 0) {
    return { command: "", args: [] };
  }
  return {
    command: tokens[0],
    args: tokens.slice(1),
  };
}

export function suggestSlug(displayName: string): string {
  return displayName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function formatLatencyMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) {
    return "—";
  }
  if (ms < 1) {
    return "<1 ms";
  }
  return `${Math.round(ms)} ms`;
}

export interface HealthVisualMeta {
  label: string;
  dotClass: string;
  textClass: string;
  pulse: boolean;
}

const HEALTH_META: Record<UpstreamHealthState, HealthVisualMeta> = {
  healthy: {
    label: "Healthy",
    dotClass: "bg-success-fill",
    textClass: "text-status-healthy",
    pulse: false,
  },
  degraded: {
    label: "Degraded",
    dotClass: "bg-warning-fill",
    textClass: "text-status-degraded",
    pulse: false,
  },
  restarting: {
    label: "Restarting",
    dotClass: "bg-status-restarting",
    textClass: "text-status-restarting",
    pulse: true,
  },
  starting: {
    label: "Starting",
    dotClass: "bg-status-starting",
    textClass: "text-status-starting",
    pulse: true,
  },
  failed: {
    label: "Failed",
    dotClass: "bg-danger-fill",
    textClass: "text-status-failed",
    pulse: false,
  },
  disabled: {
    label: "Disabled",
    dotClass: "bg-status-disabled",
    textClass: "text-muted-foreground",
    pulse: false,
  },
  unknown: {
    label: "Unknown",
    dotClass: "bg-status-unknown",
    textClass: "text-muted-foreground",
    pulse: false,
  },
};

export function getHealthVisualMeta(state: UpstreamHealthState): HealthVisualMeta {
  return HEALTH_META[state] ?? HEALTH_META.unknown;
}

export function formatTransportLabel(transport: UpstreamTransport): string {
  switch (transport) {
    case "stdio":
      return "stdio";
    case "streamable_http":
      return "Streamable HTTP";
    case "sse":
      return "SSE";
  }
}

export function formatSessionModeLabel(mode: SessionMode): string {
  return mode === "per_session" ? "Per-session" : "Shared pool";
}

export interface ParsedValidationErrors {
  general: string;
  fields: Record<string, string>;
}

export function extractApiValidationErrors(err: unknown): ParsedValidationErrors {
  if (!(err instanceof ApiClientError)) {
    return {
      general: err instanceof Error ? err.message : "An unexpected error occurred",
      fields: {},
    };
  }

  const fields: Record<string, string> = {};
  const details = err.details ?? {};

  // Handle details.field_map or details.fields map if provided
  if (details.field_map && typeof details.field_map === "object" && !Array.isArray(details.field_map)) {
    for (const [k, v] of Object.entries(details.field_map as Record<string, unknown>)) {
      if (typeof v === "string" && !fields[k]) {
        fields[k] = v;
      }
    }
  }
  if (details.fields && typeof details.fields === "object" && !Array.isArray(details.fields)) {
    for (const [k, v] of Object.entries(details.fields as Record<string, unknown>)) {
      if (typeof v === "string" && !fields[k]) {
        fields[k] = v;
      }
    }
  }

  // Handle FastAPI / Pydantic validation errors array in details.fields or details.errors
  const errorList = Array.isArray(details.fields)
    ? details.fields
    : Array.isArray(details.errors)
      ? details.errors
      : null;
  if (errorList) {
    for (const item of errorList) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const loc = Array.isArray(rec.loc) ? rec.loc : [];
        const msg = typeof rec.msg === "string" ? rec.msg : undefined;
        const fieldName =
          typeof rec.field === "string" && rec.field.length > 0
            ? rec.field
            : loc.length > 0
              ? String(loc[loc.length - 1])
              : undefined;
        if (fieldName && msg && !fields[fieldName]) {
          fields[fieldName] = msg;
        }
      }
    }
  }

  // Handle single field hint in details.field
  if (typeof details.field === "string" && !fields[details.field]) {
    fields[details.field] = err.message;
  }

  return {
    general: err.message,
    fields,
  };
}
