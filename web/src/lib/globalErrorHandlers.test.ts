import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "./api";
import {
  installGlobalErrorHandlers,
  notifyErrorToast,
  resetErrorToastDedupe,
} from "./globalErrorHandlers";

vi.mock("@/components/ui/toast", () => ({
  pushToast: vi.fn(),
}));

import { pushToast } from "@/components/ui/toast";

describe("globalErrorHandlers", () => {
  afterEach(() => {
    resetErrorToastDedupe();
    vi.clearAllMocks();
  });

  it("suppresses AbortError and 401 errors while deduplicating repeated messages", () => {
    const abort = new DOMException("aborted", "AbortError");
    expect(notifyErrorToast(abort)).toBe(false);
    expect(
      notifyErrorToast(new ApiClientError(401, "UNAUTHENTICATED", "Sign in"))
    ).toBe(false);
    expect(pushToast).not.toHaveBeenCalled();

    expect(notifyErrorToast(new TypeError("Failed to fetch"), "fallback", 10_000)).toBe(true);
    expect(notifyErrorToast(new TypeError("Failed to fetch"), "fallback", 11_000)).toBe(false);
    expect(notifyErrorToast(new TypeError("Failed to fetch"), "fallback", 15_000)).toBe(true);
    expect(pushToast).toHaveBeenCalledTimes(2);
    expect(pushToast).toHaveBeenCalledWith(
      "Cannot reach the OpenResearchStudio server. Please check that it is running and try again.",
      "destructive"
    );
  });

  it("installGlobalErrorHandlers ignores benign ResizeObserver errors and recovers chunk failures", () => {
    const attemptReload = vi.fn(() => true);
    const notify = vi.fn();
    const cleanup = installGlobalErrorHandlers(window, { attemptReload, notify });
    try {
      window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop limit exceeded" }));
      expect(notify).not.toHaveBeenCalled();
      expect(attemptReload).not.toHaveBeenCalled();

      const chunkEv = new ErrorEvent("error", {
        message: "error loading dynamically imported module: http://example.test:8790/assets/x.js",
        cancelable: true,
      });
      window.dispatchEvent(chunkEv);
      expect(attemptReload).toHaveBeenCalledTimes(1);
      expect(chunkEv.defaultPrevented).toBe(true);

      window.dispatchEvent(new ErrorEvent("error", { message: "Unexpected widget glitch" }));
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });
});
