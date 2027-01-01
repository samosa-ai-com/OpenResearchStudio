import { lazy, type ComponentType, type LazyExoticComponent } from "react";

export const CHUNK_RELOAD_STORAGE_KEY = "ors:chunk-reload-ts";
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_ERROR_PATTERNS: RegExp[] = [
  /error loading dynamically imported module/i, // Firefox
  /failed to fetch dynamically imported module/i, // Chromium / Edge
  /importing a module script failed/i, // Safari / WebKit
  /loading (?:css )?chunk [\w-]+ failed/i, // Bundler chunk errors
  /unable to preload css for/i, // Vite CSS preload errors
];

let memoryReloadTimestamp: number | null = null;

function readStorageTimestamp(storage: Storage | null): number | null {
  if (storage) {
    try {
      const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    } catch {
      // Storage blocked or unavailable; fall through to in-memory guard.
    }
  }
  return memoryReloadTimestamp;
}

function writeStorageTimestamp(storage: Storage | null, ts: number): void {
  memoryReloadTimestamp = ts;
  if (storage) {
    try {
      storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(ts));
    } catch {
      // Keep in-memory fallback timestamp set above.
    }
  }
}

function resolveDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore SecurityError when storage is disabled.
  }
  return null;
}

/**
 * Returns true when an error (or its nested `cause`) looks like a failed dynamic
 * import / stale hashed asset fetch caused by a rebuild or deploy while the tab stayed open.
 */
export function isChunkLoadError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current != null; depth += 1) {
    if (typeof current === "string") {
      const text = current;
      if (CHUNK_ERROR_PATTERNS.some((re) => re.test(text))) return true;
      return false;
    }
    if (typeof current === "object") {
      const rec = current as { name?: unknown; message?: unknown; cause?: unknown };
      if (typeof rec.name === "string" && rec.name === "ChunkLoadError") return true;
      if (
        typeof rec.message === "string" &&
        CHUNK_ERROR_PATTERNS.some((re) => re.test(rec.message as string))
      ) {
        return true;
      }
      current = rec.cause;
      continue;
    }
    break;
  }
  return false;
}

export function clearChunkReloadCooldown(storage?: Storage): void {
  memoryReloadTimestamp = null;
  const target = storage ?? resolveDefaultStorage();
  if (!target) return;
  try {
    target.removeItem(CHUNK_RELOAD_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Triggers a single hard reload if no chunk-triggered reload occurred within
 * `CHUNK_RELOAD_COOLDOWN_MS`, preventing infinite reload loops when offline or down.
 */
export function attemptChunkReload(opts?: {
  storage?: Storage;
  now?: number;
  reload?: () => void;
}): boolean {
  const storage = opts?.storage ?? resolveDefaultStorage();
  const now = opts?.now ?? Date.now();
  const lastTs = readStorageTimestamp(storage);

  if (lastTs !== null && now >= lastTs && now - lastTs < CHUNK_RELOAD_COOLDOWN_MS) {
    return false;
  }

  writeStorageTimestamp(storage, now);
  const doReload =
    opts?.reload ??
    (() => {
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    });
  doReload();
  return true;
}

/**
 * Wraps `React.lazy` so stale hashed module failures automatically trigger one
 * cooldown-guarded page reload before falling back to the route ErrorBoundary.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  opts?: {
    fallbackDelayMs?: number;
    attemptReload?: () => boolean;
  }
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await importer();
    } catch (error) {
      const tryReload = opts?.attemptReload ?? attemptChunkReload;
      if (isChunkLoadError(error) && tryReload()) {
        const delayMs = Math.max(0, opts?.fallbackDelayMs ?? 3500);
        await new Promise<void>((resolve) => {
          globalThis.setTimeout(resolve, delayMs);
        });
      }
      throw error;
    }
  });
}

/**
 * Installs Vite's `vite:preloadError` listener so preload CSS/JS failures
 * after a rebuild recover transparently with a single reload.
 */
export function installVitePreloadErrorHandler(
  target?: Window,
  attemptReload: () => boolean = attemptChunkReload
): () => void {
  const win = target ?? (typeof window !== "undefined" ? window : undefined);
  if (!win) return () => {};

  const handler = (event: Event) => {
    if (attemptReload()) {
      event.preventDefault();
    }
  };

  win.addEventListener("vite:preloadError", handler);
  return () => {
    win.removeEventListener("vite:preloadError", handler);
  };
}
