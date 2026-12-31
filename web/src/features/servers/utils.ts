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

    // Only where it protects something: in C:\data it is part of the path.
    if (ch === "\\" && !inSingle && /[\s"'\\]/.test(input[i + 1] ?? "")) {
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

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

/** The reverse of splitCommandLine: quotes only what needs it. */
export function joinCommandLine(command: string, args: string[]): string {
  const quote = (part: string) => {
    if (/^[\w@%+=:,./${}-]+$/.test(part)) return part;
    if (!part.includes("'")) return `'${part}'`;
    return `"${part.replace(/[\\"]/g, "\\$&")}"`;
  };
  return command ? [command, ...args].map(quote).join(" ") : "";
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

/** What is wrong with a server, or null when there is nothing to say. */
export function describeTrouble(
  server: UpstreamServerDTO
): { tone: "danger" | "warning" | "info"; label: string } | null {
  if (!server.enabled) return null;
  if (server.runtime?.breaker_state === "open") {
    return { tone: "danger", label: "Paused after repeated failures" };
  }
  switch (server.runtime?.health_state) {
    case "failed":
      return { tone: "danger", label: "Not working" };
    case "degraded":
      return { tone: "warning", label: "Unstable" };
    case "starting":
    case "restarting":
      return { tone: "info", label: "Starting" };
    default:
      return null;
  }
}

export const TRANSPORT_LABELS: Record<UpstreamTransport, string> = {
  stdio: "On this computer",
  streamable_http: "Web address",
  sse: "Older web address (SSE)",
};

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

  // Handle details.fields map if provided
  if (details.fields && typeof details.fields === "object" && !Array.isArray(details.fields)) {
    for (const [k, v] of Object.entries(details.fields as Record<string, unknown>)) {
      if (typeof v === "string") {
        fields[k] = v;
      }
    }
  }

  // Handle FastAPI / Pydantic validation errors array in details.errors
  if (Array.isArray(details.errors)) {
    for (const item of details.errors) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const loc = Array.isArray(rec.loc) ? rec.loc : [];
        const msg = typeof rec.msg === "string" ? rec.msg : undefined;
        const fieldName = loc.length > 0 ? String(loc[loc.length - 1]) : undefined;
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
