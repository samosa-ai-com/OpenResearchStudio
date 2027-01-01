import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LogsPage from "./index";
import type { ApiSchemas } from "@/lib/api";
import { sseStore } from "@/lib/sse";

type AuditLogDTO = ApiSchemas["AuditLogDTO"];
type AuditLogListResponse = ApiSchemas["AuditLogListResponse"];
type UpstreamServerListResponse = ApiSchemas["UpstreamServerListResponse"];

function makeAuditEntry(overrides: Partial<AuditLogDTO> = {}): AuditLogDTO {
  return {
    id: 101,
    ts: "2026-12-16T12:00:00Z",
    actor_type: "agent",
    machine_id: "m-1",
    machine_display_name: "MacBook Pro",
    agent_id: "a-1",
    agent_display_name: "Cursor",
    token_prefix: "ors_abcd",
    client_ip: "127.0.0.1",
    server_slug: "github",
    mcp_method: "tools/call",
    tool_name: "github__create_issue",
    redacted_args: '{"repo":"acme/app","token":"[REDACTED]"}',
    status: "ok",
    error_code: null,
    duration_ms: 48.5,
    ...overrides,
  };
}

function makeServersResponse(): UpstreamServerListResponse {
  return {
    items: [
      {
        id: "srv-1",
        slug: "github",
        display_name: "GitHub MCP",
        namespace_prefix: "github__",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        cwd: null,
        url: null,
        env_refs: {},
        headers_refs: {},
        accept_encoding_identity: false,
        oauth_config: null,
        enabled: true,
        session_mode: "shared_pool",
        startup_mode: "eager",
        restart_policy: "on_failure",
        max_sessions: 8,
        ping_interval_s: 30,
        request_timeout_s: 60,
        tags: [],
        created_at: "2026-12-16T00:00:00Z",
        updated_at: "2026-12-16T00:00:00Z",
        runtime: {
          health_state: "healthy",
          breaker_state: "closed",
          consecutive_failures: 0,
          crashes_in_window: 0,
          has_started: true,
          in_flight_calls: 0,
          active_sessions: 1,
          tool_count: 5,
          resource_count: 0,
          prompt_count: 0,
          aliased_tool_count: 0,
          restart_attempts: 0,
          session_dead: false,
          p95_latency_ms: 42,
          last_error: null,
          last_failure_at: null,
          last_success_at: "2026-12-16T00:00:00Z",
          last_transition_at: "2026-12-16T00:00:00Z",
        },
      },
    ],
    total: 1,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>
  );
}

describe("LogsPage (Screen 8)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders audit filters, export buttons, and sends filter query params", async () => {
    const auditResponse: AuditLogListResponse = {
      items: [makeAuditEntry()],
      total: 1,
      limit: 25,
      offset: 0,
      has_more: false,
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit/export")) {
        return new Response('{"id":101}\n', {
          status: 200,
          headers: {
            "content-type": "application/x-ndjson",
            "content-disposition": 'attachment; filename="audit.jsonl"',
          },
        });
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse(auditResponse);
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    fireEvent.click(screen.getByRole("button", { name: /export ▾/i }));
    expect(
      screen.getByRole("menuitem", { name: /export jsonl/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /export csv/i })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Search audit logs")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by server")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by status")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /more filters/i }));
    expect(screen.getByLabelText("Filter by MCP method")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter since date")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter until date")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("github__create_issue")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Filter by status"), {
      target: { value: "denied" },
    });

    await waitFor(() => {
      const calls = fetchMock.mock.calls.map(([u]) =>
        typeof u === "string" ? u : u.toString()
      );
      expect(calls.some((u) => u.includes("/api/v1/audit") && u.includes("status=denied"))).toBe(true);
    });
  });

  it("opens row detail drawer and pretty-prints redacted args JSON", async () => {
    const auditResponse: AuditLogListResponse = {
      items: [makeAuditEntry()],
      total: 1,
      limit: 25,
      offset: 0,
      has_more: false,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse(auditResponse);
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    const rowTool = await screen.findByText("github__create_issue");
    fireEvent.click(rowTool);

    const dialog = await screen.findByRole("dialog", {
      name: /audit entry #101/i,
    });
    expect(dialog).toBeInTheDocument();

    const pre = screen.getByTestId("redacted-args-json");
    expect(pre.textContent).toBe(
      JSON.stringify({ repo: "acme/app", token: "[REDACTED]" }, null, 2)
    );
  });

  it("renders live SSE terminal controls (pause, auto-scroll, search, server filter, clear)", async () => {
    const auditResponse: AuditLogListResponse = {
      items: [],
      total: 0,
      limit: 25,
      offset: 0,
      has_more: false,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse(auditResponse);
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    fireEvent.click(screen.getByRole("tab", { name: "Live Activity Stream" }));
    expect(screen.getByTestId("live-sse-terminal")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Filter live stream output")
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Filter live stream by server")
    ).toBeInTheDocument();

    const pauseBtn = screen.getByRole("button", { name: /pause stream/i });
    fireEvent.click(pauseBtn);
    expect(
      screen.getByRole("button", { name: /resume stream/i })
    ).toBeInTheDocument();

    const autoScrollBtn = screen.getByRole("button", {
      name: /auto-scroll/i,
    });
    expect(autoScrollBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(autoScrollBtn);
    expect(autoScrollBtn).toHaveAttribute("aria-pressed", "false");
  });

  it("renders Studio forensic diagnostics summary, debug prompt, and manual issue submission", async () => {
    const diagSummary = {
      total_incidents: 1,
      counts_by_severity: { critical: 0, error: 1, warning: 0, info: 0 },
      behavioral_flags: 1,
      counts_by_category: { behavioral_loop: 1 },
      top_error_codes: [{ code: "RETRY_LOOP", count: 1 }],
      recent_incidents: [
        {
          id: "inc-1",
          ts: "2026-12-28T12:00:00Z",
          severity: "error",
          category: "behavioral_loop",
          title: "Repeated identical tool call: advance_phase",
          message: "Agent called advance_phase 3 times within 60s.",
          project_slug: "demo-study",
          actor: "local/lead-researcher",
          tool_name: "advance_phase",
          error_code: "RETRY_LOOP",
          source: "detector",
        },
      ],
      diagnostics_dir: "/tmp/ors/diagnostics",
      global_incidents_path: "/tmp/ors/diagnostics/incidents.jsonl",
      global_events_path: "/tmp/ors/diagnostics/events.jsonl",
      summary_markdown_path: "/tmp/ors/diagnostics/LATEST_SUMMARY.md",
      debug_prompt: "Inspect /tmp/ors/diagnostics/LATEST_SUMMARY.md",
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/studio/diagnostics/summary")) {
        return jsonResponse(diagSummary);
      }
      if (url === "/api/v1/studio/diagnostics/issues" && init?.method === "POST") {
        return jsonResponse({ incident: { id: "inc-2" } }, 201);
      }
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0, has_more: false });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    expect(await screen.findByTestId("diagnostics-panel")).toBeInTheDocument();
    expect(
      await screen.findByText(/Repeated identical tool call: advance_phase/)
    ).toBeInTheDocument();
    expect(screen.getByTestId("copy-debug-prompt")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Log Issue/i }));
    fireEvent.change(screen.getByPlaceholderText(/Short issue title/i), {
      target: { value: "Missing parser warning" },
    });
    fireEvent.change(screen.getByPlaceholderText(/Describe what happened/i), {
      target: { value: "Table parser skipped footnote values." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Incident/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) => String(u) === "/api/v1/studio/diagnostics/issues" && init?.method === "POST"
        )
      ).toBe(true);
    });
  });

  it("renders single-viewport cockpit with all 3 Full-Size expand buttons", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/studio/diagnostics/summary")) {
        return jsonResponse({
          total_incidents: 0,
          counts_by_severity: { critical: 0, error: 0, warning: 0, info: 0 },
          behavioral_flags: 0,
          counts_by_category: {},
          top_error_codes: [],
          recent_incidents: [],
          diagnostics_dir: "/tmp/ors/diagnostics",
          global_incidents_path: "/tmp/ors/diagnostics/incidents.jsonl",
          global_events_path: "/tmp/ors/diagnostics/events.jsonl",
          summary_markdown_path: "/tmp/ors/diagnostics/LATEST_SUMMARY.md",
          debug_prompt: "Inspect diagnostics",
        });
      }
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse({ items: [makeAuditEntry()], total: 1, limit: 25, offset: 0, has_more: false });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    expect(screen.getByTestId("logs-cockpit")).toBeInTheDocument();
    expect(screen.getByTestId("expand-audit-log-btn")).toBeInTheDocument();
    expect(await screen.findByTestId("expand-diagnostics-btn")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Live Activity Stream" }));
    expect(screen.getByTestId("expand-live-terminal-btn")).toBeInTheDocument();
  });

  it("stacks AuditDetailDrawer (z-[60]) above Full-Size Audit Log modal (z-50) with LIFO Escape", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse({ items: [makeAuditEntry()], total: 1, limit: 25, offset: 0, has_more: false });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    fireEvent.click(screen.getByTestId("expand-audit-log-btn"));
    const modal = await screen.findByRole("dialog", { name: /audit log — full view/i });
    expect(modal.className).toContain("z-50");

    const toolBtn = await within(modal).findByText("github__create_issue");
    fireEvent.click(toolBtn);

    const drawer = await screen.findByTestId("audit-detail-drawer");
    expect(drawer.className).toContain("z-[60]");

    // First Escape closes only the drawer, keeping the Full-Size Audit modal open
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("audit-detail-drawer")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("dialog", { name: /audit log — full view/i })).toBeInTheDocument();

    // Second Escape closes the Full-Size Audit modal
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /audit log — full view/i })).not.toBeInTheDocument();
    });
  });

  it("opens Diagnostics Full-Size modal showing incidents", async () => {
    const diagSummary = {
      total_incidents: 1,
      counts_by_severity: { critical: 0, error: 1, warning: 0, info: 0 },
      behavioral_flags: 0,
      counts_by_category: { tool_error: 1 },
      top_error_codes: [],
      recent_incidents: [
        {
          id: "inc-m4",
          ts: "2026-12-30T10:00:00Z",
          severity: "error",
          category: "tool_error",
          title: "Upstream timeout on query_docs",
          message: "Timed out after 30s.",
          source: "detector",
        },
      ],
      diagnostics_dir: "/tmp/ors/diagnostics",
      global_incidents_path: "/tmp/ors/diagnostics/incidents.jsonl",
      global_events_path: "/tmp/ors/diagnostics/events.jsonl",
      summary_markdown_path: "/tmp/ors/diagnostics/LATEST_SUMMARY.md",
      debug_prompt: "Inspect diagnostics",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/studio/diagnostics/summary")) {
        return jsonResponse(diagSummary);
      }
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0, has_more: false });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    const expandBtn = await screen.findByTestId("expand-diagnostics-btn");
    fireEvent.click(expandBtn);

    const modal = await screen.findByRole("dialog", {
      name: /studio forensic diagnostics & incidents/i,
    });
    expect(within(modal).getByText("Upstream timeout on query_docs")).toBeInTheDocument();
  });

  it("auto-scrolls Live SSE Stream fullscreen container when new SSE events arrive", async () => {
    const stderrHandlers = new Set<(payload: unknown, eventId: string | null) => void>();
    const origSubscribe = sseStore.subscribe.bind(sseStore);
    vi.spyOn(sseStore, "subscribe").mockImplementation((topic, listener) => {
      const fn = listener as (payload: unknown, eventId: string | null) => void;
      if (topic === "server.stderr") stderrHandlers.add(fn);
      const unsub = origSubscribe(topic, listener);
      return () => {
        if (topic === "server.stderr") stderrHandlers.delete(fn);
        unsub();
      };
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse(makeServersResponse());
      }
      if (url.startsWith("/api/v1/audit")) {
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0, has_more: false });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<LogsPage />);

    fireEvent.click(screen.getByRole("tab", { name: "Live Activity Stream" }));
    fireEvent.click(screen.getByTestId("expand-live-terminal-btn"));
    const fsTerminal = await screen.findByTestId("live-sse-terminal-fullscreen");
    Object.defineProperty(fsTerminal, "scrollHeight", {
      configurable: true,
      get: () => 420,
    });

    act(() => {
      for (const fn of stderrHandlers) {
        fn(
          {
            server_id: "srv-1",
            server_slug: "github",
            line: "worker connected",
            seq: 1,
            ts: "2026-12-30T12:00:00Z",
          },
          "evt-m4-1"
        );
      }
    });

    await waitFor(() => {
      expect(within(fsTerminal).getByText("worker connected")).toBeInTheDocument();
      expect(fsTerminal.scrollTop).toBe(420);
    });
  });
});
