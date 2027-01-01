const NETWORK_ERROR_PATTERNS: RegExp[] = [
  /failed to fetch/i,
  /networkerror when attempting to fetch/i,
  /load failed/i,
  /network request failed/i,
  /err_connection_refused/i,
  /err_network/i,
];

const RAW_HTTP_ONLY_RE = /^HTTP\s+\d{3}$/i;
const REQUEST_FAILED_STATUS_RE = /^Request failed with status \d{3}$/i;

export function looksLikeHtml(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed) ||
    /^<head[\s>]/i.test(trimmed) ||
    /^<body[\s>]/i.test(trimmed) ||
    /<\/(?:html|body|div|p|h1)>/i.test(trimmed)
  );
}

export function friendlyHttpMessage(status: number): string {
  switch (status) {
    case 0:
      return "Cannot reach the OpenResearchStudio server. Please check that it is running and try again.";
    case 400:
      return "The request could not be processed. Please check your input and try again.";
    case 401:
      return "Your session has expired. Please sign in again.";
    case 403:
      return "You do not have permission to perform this action.";
    case 404:
      return "The requested item was not found.";
    case 408:
      return "The request timed out. Please try again.";
    case 409:
      return "This action conflicts with the current state. Refresh and try again.";
    case 413:
      return "The uploaded file or request is too large.";
    case 415:
      return "This file format or media type is not supported.";
    case 422:
      return "Please check the submitted fields and try again.";
    case 429:
      return "Too many requests right now. Please wait a moment and try again.";
    case 500:
      return "An unexpected server error occurred. Please try again.";
    case 502:
      return "The upstream service or gateway returned an invalid response. Please try again.";
    case 503:
      return "The server is temporarily busy or unavailable. Please try again in a moment.";
    case 504:
      return "The server took too long to respond. Please try again.";
    default:
      if (status >= 500) return "A server error occurred. Please try again.";
      if (status >= 400) return "The request could not be completed. Please try again.";
      return "Something went wrong. Please try again.";
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const rec = error as { name?: unknown };
  return rec.name === "AbortError";
}

export function isNetworkError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object") {
    const rec = error as { status?: unknown; code?: unknown; message?: unknown; name?: unknown };
    if (rec.code === "NETWORK_ERROR" || rec.status === 0) return true;
    if (typeof rec.message === "string" && NETWORK_ERROR_PATTERNS.some((re) => re.test(rec.message as string))) {
      return true;
    }
  }
  if (typeof error === "string") {
    return NETWORK_ERROR_PATTERNS.some((re) => re.test(error));
  }
  return false;
}

export function formatErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again."
): string {
  if (error == null) return fallback;
  if (isNetworkError(error)) return friendlyHttpMessage(0);

  let raw = "";
  let status: number | undefined;
  if (typeof error === "string") {
    raw = error.trim();
  } else if (typeof error === "object") {
    const rec = error as { status?: unknown; message?: unknown };
    if (typeof rec.status === "number") status = rec.status;
    if (typeof rec.message === "string") raw = rec.message.trim();
  }

  if (!raw || raw === "[object Object]") {
    return typeof status === "number" ? friendlyHttpMessage(status) : fallback;
  }
  if (looksLikeHtml(raw)) {
    return typeof status === "number" ? friendlyHttpMessage(status) : fallback;
  }
  if (RAW_HTTP_ONLY_RE.test(raw) || REQUEST_FAILED_STATUS_RE.test(raw)) {
    const code = Number(raw.replace(/\D+/g, ""));
    return Number.isFinite(code) && code > 0 ? friendlyHttpMessage(code) : fallback;
  }
  // Never dump raw JSON envelopes into user-facing banners/toasts
  if (raw.startsWith("{") && raw.includes('"error"')) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown }; detail?: unknown };
      if (typeof parsed?.error?.message === "string" && parsed.error.message.trim()) {
        return parsed.error.message.trim();
      }
      if (typeof parsed?.detail === "string" && parsed.detail.trim()) {
        return parsed.detail.trim();
      }
    } catch {
      return typeof status === "number" ? friendlyHttpMessage(status) : fallback;
    }
  }
  return raw;
}
