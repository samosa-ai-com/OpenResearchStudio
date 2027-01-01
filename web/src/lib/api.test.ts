import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, api, downloadBlobFromApi, parseApiErrorResponse } from "./api";
import { formatErrorMessage } from "./errorFormatting";
import { studioApi } from "@/features/studio/studioApi";

describe("api client and error parsing", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses canonical ErrorEnvelopeDTO and surfaces CLIENT_TOKEN_FORBIDDEN_ON_ADMIN_API", () => {
    const err = parseApiErrorResponse(403, {
      error: {
        code: "CLIENT_TOKEN_FORBIDDEN_ON_ADMIN_API",
        message: "Client bearer tokens cannot access the admin API",
        details: { plane: "control" },
      },
    });

    expect(err).toBeInstanceOf(ApiClientError);
    expect(err.status).toBe(403);
    expect(err.code).toBe("CLIENT_TOKEN_FORBIDDEN_ON_ADMIN_API");
    expect(err.isClientTokenForbidden).toBe(true);
    expect(err.isLanPasswordRequired).toBe(false);
    expect(err.isUnauthenticated).toBe(false);
    expect(err.details).toEqual({ plane: "control" });
  });

  it("sends credentials: include and parses JSON responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ authenticated: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await api.get<{ authenticated: boolean }>("/api/v1/auth/status");

    expect(res.authenticated).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/status",
      expect.objectContaining({
        method: "GET",
        credentials: "include",
      })
    );
  });

  it("throws ApiClientError on non-2xx JSON error envelope", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "LAN_PASSWORD_REQUIRED",
            message: "Admin password required in LAN mode",
            details: {},
          },
        }),
        {
          status: 403,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.get("/api/v1/servers")).rejects.toMatchObject({
      status: 403,
      code: "LAN_PASSWORD_REQUIRED",
      isLanPasswordRequired: true,
    });
  });

  it("maps browser network failures to friendly NETWORK_ERROR", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(api.get("/api/v1/servers")).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
      message: expect.stringMatching(/Cannot reach the OpenResearchStudio server/i),
    });
    await expect(studioApi.get("/projects")).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
  });

  it("never surfaces raw HTML gateway error bodies or corrupt 200 JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        })
      )
    );
    await expect(studioApi.get("/projects")).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/invalid response/i),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("not-json{", {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    );
    await expect(studioApi.get("/projects")).rejects.toMatchObject({
      status: 200,
      code: "INVALID_RESPONSE",
    });
    await expect(api.get("/api/v1/servers")).rejects.toMatchObject({
      status: 200,
      code: "INVALID_RESPONSE",
    });
  });

  it("summarizes generic 422 Request validation failed using details.fields", () => {
    const err = parseApiErrorResponse(422, {
      error: {
        code: "UNPROCESSABLE_ENTITY",
        message: "Request validation failed",
        details: {
          fields: [{ loc: ["body", "port"], msg: "must be a whole number", type: "int_parsing" }],
        },
      },
    });
    expect(err.message).toBe("Invalid 'port': must be a whole number");
  });

  it("downloadBlobFromApi parses JSON error envelopes and dispatches 401 event", async () => {
    const onUnauth = vi.fn();
    window.addEventListener("ors:unauthenticated", onUnauth);
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: { code: "UNAUTHENTICATED", message: "Sign in required" },
            }),
            { status: 401, headers: { "content-type": "application/json" } }
          )
        )
      );
      await expect(downloadBlobFromApi("/api/v1/backup/export", "b.zip")).rejects.toMatchObject({
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Sign in required",
      });
      expect(onUnauth).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("ors:unauthenticated", onUnauth);
    }
  });

  it("formatErrorMessage strips HTML, raw JSON envelopes, and raw HTTP codes", () => {
    expect(formatErrorMessage(new TypeError("Failed to fetch"))).toMatch(/Cannot reach/i);
    expect(formatErrorMessage("<!DOCTYPE html><html>err</html>")).toBe(
      "Something went wrong. Please try again."
    );
    expect(formatErrorMessage("HTTP 503")).toMatch(/temporarily busy/i);
    expect(formatErrorMessage('{"error":{"code":"X","message":"Nice msg"}}')).toBe("Nice msg");
  });
});
