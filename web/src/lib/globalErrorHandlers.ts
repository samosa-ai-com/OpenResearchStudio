import { pushToast } from "@/components/ui/toast";
import { ApiClientError } from "@/lib/api";
import { attemptChunkReload, isChunkLoadError } from "@/lib/chunkRecovery";
import { formatErrorMessage, isAbortError } from "@/lib/errorFormatting";

const TOAST_DEDUPE_WINDOW_MS = 4_000;
const BENIGN_WINDOW_ERROR_PATTERNS: RegExp[] = [
  /ResizeObserver loop/i,
  /Script error\.?$/i,
];

const recentToastTimestamps = new Map<string, number>();

export function resetErrorToastDedupe(): void {
  recentToastTimestamps.clear();
}

function isUnauthenticatedError(error: unknown): boolean {
  if (error instanceof ApiClientError && error.isUnauthenticated) return true;
  if (error && typeof error === "object" && (error as { status?: unknown }).status === 401) {
    return true;
  }
  return false;
}

/**
 * Emits a deduplicated, user-friendly destructive toast for unexpected errors.
 * Automatically suppresses aborted requests and 401 errors handled by `LoginGate`.
 */
export function notifyErrorToast(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
  now: number = Date.now()
): boolean {
  if (isAbortError(error) || isUnauthenticatedError(error)) {
    return false;
  }
  const message = formatErrorMessage(error, fallback);
  const lastShown = recentToastTimestamps.get(message);
  if (lastShown !== undefined && now - lastShown < TOAST_DEDUPE_WINDOW_MS) {
    return false;
  }
  recentToastTimestamps.set(message, now);
  // Keep map small over long sessions
  if (recentToastTimestamps.size > 32) {
    for (const [key, ts] of recentToastTimestamps.entries()) {
      if (now - ts >= TOAST_DEDUPE_WINDOW_MS) {
        recentToastTimestamps.delete(key);
      }
    }
  }
  pushToast(message, "destructive");
  return true;
}

/**
 * Installs global `unhandledrejection` and `error` listeners so uncaught async
 * failures and late dynamic-import errors recover or show a friendly message.
 */
export function installGlobalErrorHandlers(
  target?: Window,
  opts?: {
    attemptReload?: () => boolean;
    notify?: (error: unknown) => void;
  }
): () => void {
  const win = target ?? (typeof window !== "undefined" ? window : undefined);
  if (!win) return () => {};

  const tryReload = opts?.attemptReload ?? attemptChunkReload;
  const notify = opts?.notify ?? ((err: unknown) => notifyErrorToast(err));

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    if (isAbortError(reason)) {
      event.preventDefault();
      return;
    }
    if (isChunkLoadError(reason)) {
      if (tryReload()) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      notify("OpenResearchStudio was updated. Please reload the page to continue.");
      return;
    }
    if (isUnauthenticatedError(reason)) {
      return;
    }
    event.preventDefault();
    notify(reason);
  };

  const onWindowError = (event: ErrorEvent) => {
    const errObj: unknown = event.error ?? event.message;
    if (typeof event.message === "string" && BENIGN_WINDOW_ERROR_PATTERNS.some((re) => re.test(event.message))) {
      return;
    }
    if (isAbortError(errObj)) return;
    if (isChunkLoadError(errObj)) {
      if (tryReload()) {
        event.preventDefault();
        return;
      }
      notify("OpenResearchStudio was updated. Please reload the page to continue.");
      return;
    }
    notify(errObj);
  };

  win.addEventListener("unhandledrejection", onUnhandledRejection);
  win.addEventListener("error", onWindowError);
  return () => {
    win.removeEventListener("unhandledrejection", onUnhandledRejection);
    win.removeEventListener("error", onWindowError);
  };
}
