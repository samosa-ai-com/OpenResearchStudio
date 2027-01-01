import type { components, paths } from "./api-types";
import {
  friendlyHttpMessage,
  isAbortError,
  looksLikeHtml,
} from "./errorFormatting";

export type ApiPaths = paths;
export type ApiSchemas = components["schemas"];

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get isClientTokenForbidden(): boolean {
    return (
      this.status === 403 &&
      this.code === "CLIENT_TOKEN_FORBIDDEN_ON_ADMIN_API"
    );
  }

  get isLanPasswordRequired(): boolean {
    return this.status === 403 && this.code === "LAN_PASSWORD_REQUIRED";
  }

  get isUnauthenticated(): boolean {
    return (
      this.status === 401 ||
      this.code === "UNAUTHENTICATED" ||
      this.code === "SESSION_EXPIRED" ||
      this.code === "INVALID_CREDENTIALS"
    );
  }
}

export interface ApiRequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | boolean | null | undefined>
): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export function parseApiErrorResponse(
  status: number,
  rawBody: unknown,
  fallbackText?: string
): ApiClientError {
  const safeFallback =
    fallbackText && !looksLikeHtml(fallbackText) && !/^HTTP\s+\d{3}$/i.test(fallbackText.trim())
      ? fallbackText.trim().slice(0, 240)
      : friendlyHttpMessage(status);

  if (
    rawBody &&
    typeof rawBody === "object" &&
    "error" in rawBody &&
    rawBody.error &&
    typeof rawBody.error === "object"
  ) {
    const err = rawBody.error as Record<string, unknown>;
    const code =
      typeof err.code === "string" && err.code.length > 0
        ? err.code
        : `HTTP_${status}`;
    const details =
      err.details && typeof err.details === "object"
        ? (err.details as Record<string, unknown>)
        : {};
    let message =
      typeof err.message === "string" && err.message.trim().length > 0
        ? err.message.trim()
        : safeFallback;

    if (looksLikeHtml(message)) {
      message = friendlyHttpMessage(status);
    }

    // If a 422 response only has a generic top-level message, summarize the first field error.
    if (
      status === 422 &&
      message === "Request validation failed" &&
      Array.isArray(details.fields) &&
      details.fields.length > 0
    ) {
      const first = details.fields[0] as Record<string, unknown>;
      const loc = Array.isArray(first.loc)
        ? first.loc.map(String).filter((s) => s !== "body" && s !== "query")
        : [];
      const field =
        typeof first.field === "string" && first.field
          ? first.field
          : loc.join(".") || "request";
      const msg = typeof first.msg === "string" ? first.msg : "is invalid";
      message = `Invalid '${field}': ${msg}`;
    }

    return new ApiClientError(status, code, message, details);
  }

  if (rawBody && typeof rawBody === "object" && "detail" in rawBody) {
    const detail = (rawBody as { detail?: unknown }).detail;
    if (typeof detail === "string" && detail.trim() && !looksLikeHtml(detail)) {
      return new ApiClientError(status, `HTTP_${status}`, detail.trim(), {});
    }
  }

  return new ApiClientError(status, `HTTP_${status}`, safeFallback, {});
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const { body, query, headers: customHeaders, ...rest } = options;
  const url = buildUrl(path, query);
  const headers = new Headers(customHeaders);

  let serializedBody: BodyInit | undefined;
  if (body !== undefined) {
    if (
      typeof body === "string" ||
      body instanceof FormData ||
      body instanceof URLSearchParams ||
      body instanceof Blob
    ) {
      serializedBody = body;
    } else {
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      serializedBody = JSON.stringify(body);
    }
  }

  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      headers,
      body: serializedBody,
      credentials: "include",
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiClientError(0, "NETWORK_ERROR", friendlyHttpMessage(0));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");

  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event("ors:unauthenticated"));
    }
    if (isJson) {
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
      throw parseApiErrorResponse(
        response.status,
        parsed,
        response.statusText
      );
    }
    const text = await response.text().catch(() => "");
    throw parseApiErrorResponse(
      response.status,
      null,
      text && !looksLikeHtml(text) ? text : response.statusText
    );
  }

  if (isJson) {
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiClientError(
        response.status,
        "INVALID_RESPONSE",
        "Received an unexpected response from the server."
      );
    }
  }
  return (await response.text()) as T;
}

export async function downloadBlobFromApi(
  url: string,
  fallbackFilename: string
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      credentials: "include",
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiClientError(0, "NETWORK_ERROR", friendlyHttpMessage(0));
  }

  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event("ors:unauthenticated"));
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const parsed = await response.json().catch(() => null);
      throw parseApiErrorResponse(response.status, parsed, response.statusText);
    }
    const text = await response.text().catch(() => "");
    if (text.trim().startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(text);
        throw parseApiErrorResponse(response.status, parsed, response.statusText);
      } catch (err) {
        if (err instanceof ApiClientError) throw err;
      }
    }
    throw parseApiErrorResponse(
      response.status,
      null,
      text && !looksLikeHtml(text) ? text : response.statusText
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

export const api = {
  get<T = unknown>(path: string, options?: Omit<ApiRequestOptions, "method" | "body">): Promise<T> {
    return apiRequest<T>(path, { ...options, method: "GET" });
  },
  post<T = unknown>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, "method" | "body">): Promise<T> {
    return apiRequest<T>(path, { ...options, method: "POST", body });
  },
  put<T = unknown>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, "method" | "body">): Promise<T> {
    return apiRequest<T>(path, { ...options, method: "PUT", body });
  },
  patch<T = unknown>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, "method" | "body">): Promise<T> {
    return apiRequest<T>(path, { ...options, method: "PATCH", body });
  },
  delete<T = unknown>(path: string, options?: Omit<ApiRequestOptions, "method" | "body">): Promise<T> {
    return apiRequest<T>(path, { ...options, method: "DELETE" });
  },
};
