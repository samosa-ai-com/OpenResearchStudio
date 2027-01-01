import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attemptChunkReload,
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  clearChunkReloadCooldown,
  installVitePreloadErrorHandler,
  isChunkLoadError,
  lazyWithRetry,
} from "./chunkRecovery";

function makeMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
}

describe("chunkRecovery", () => {
  afterEach(() => {
    clearChunkReloadCooldown();
    vi.useRealTimers();
  });

  it("detects stale dynamic import errors across browsers and nested causes", () => {
    expect(
      isChunkLoadError(
        new TypeError(
          "error loading dynamically imported module: http://example.test:8790/assets/servers-OLDHASH.js"
        )
      )
    ).toBe(true);
    expect(
      isChunkLoadError(
        new TypeError(
          "Failed to fetch dynamically imported module: http://example.test:8790/assets/servers-OLDHASH.js"
        )
      )
    ).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk main-abc failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/app.css"))).toBe(true);

    const named = new Error("something went wrong");
    named.name = "ChunkLoadError";
    expect(isChunkLoadError(named)).toBe(true);

    const nested = new Error("route render failed", {
      cause: new TypeError("Failed to fetch dynamically imported module: /assets/a.js"),
    });
    expect(isChunkLoadError(nested)).toBe(true);
    expect(
      isChunkLoadError("error loading dynamically imported module: /assets/x.js")
    ).toBe(true);

    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(new Error("Network error"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });

  it("guards auto-reload with a cooldown window and supports explicit reset", () => {
    const storage = makeMemoryStorage();
    const reload = vi.fn();

    expect(attemptChunkReload({ storage, now: 100_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe("100000");

    // Repeated failure inside 15s cooldown must NOT trigger another reload.
    expect(attemptChunkReload({ storage, now: 105_000, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires, reload is allowed again.
    expect(
      attemptChunkReload({
        storage,
        now: 100_000 + CHUNK_RELOAD_COOLDOWN_MS,
        reload,
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);

    // Explicit reset allows immediate reload.
    clearChunkReloadCooldown(storage);
    expect(
      attemptChunkReload({
        storage,
        now: 100_000 + CHUNK_RELOAD_COOLDOWN_MS + 100,
        reload,
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("falls back safely when Storage throws", () => {
    const brokenStorage: Storage = {
      length: 0,
      clear: () => {
        throw new Error("blocked");
      },
      getItem: () => {
        throw new Error("blocked");
      },
      key: () => null,
      removeItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const reload = vi.fn();

    expect(attemptChunkReload({ storage: brokenStorage, now: 50_000, reload })).toBe(true);
    expect(attemptChunkReload({ storage: brokenStorage, now: 51_000, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("lazyWithRetry triggers reload on chunk errors and delays rejection", async () => {
    vi.useFakeTimers();
    const attemptReload = vi.fn(() => true);
    const chunkErr = new TypeError(
      "error loading dynamically imported module: http://example.test:8790/assets/servers-OLDHASH.js"
    );
    const Comp = lazyWithRetry(async () => {
      throw chunkErr;
    }, { fallbackDelayMs: 250, attemptReload });

    const payload = (Comp as unknown as { _payload: { _result: () => Promise<unknown> } })._payload;
    let settled = false;
    const promise = payload._result().catch((err) => {
      settled = true;
      return err;
    });

    await Promise.resolve();
    expect(attemptReload).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(250);
    const caught = await promise;
    expect(caught).toBe(chunkErr);
  });

  it("lazyWithRetry rethrows non-chunk errors immediately without reloading", async () => {
    const attemptReload = vi.fn(() => true);
    const boom = new Error("syntax bug");
    const Comp = lazyWithRetry(async () => {
      throw boom;
    }, { attemptReload });

    const payload = (Comp as unknown as { _payload: { _result: () => Promise<unknown> } })._payload;
    await expect(payload._result()).rejects.toBe(boom);
    expect(attemptReload).not.toHaveBeenCalled();
  });

  it("installVitePreloadErrorHandler prevents default only when reload is triggered", () => {
    const storage = makeMemoryStorage();
    const reload = vi.fn();
    const cleanup = installVitePreloadErrorHandler(window, () =>
      attemptChunkReload({ storage, now: 200_000, reload })
    );

    const first = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    const second = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
