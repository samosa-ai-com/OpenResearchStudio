import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastViewport } from "@/components/ui/toast";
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

const incident = (over: Record<string, unknown> = {}) => ({
  id: "inc-1",
  ts: "2026-12-28T12:00:00Z",
  severity: "error",
  category: "mcp_error",
  title: "MCP error in compile_manuscript",
  message: "pandoc is not installed.",
  project_slug: "demo-study",
  actor: "local/lead-researcher",
  tool_name: "studio__compile_manuscript",
  error_code: "TOOL_MISSING",
  source: "mcp",
  suggested_fix: "Install pandoc.",
  ...over,
});

const problems = (list: unknown[]) => ({
  total_incidents: list.length,
  counts_by_severity: { critical: 0, error: list.length, warning: 0, info: 0 },
  behavioral_flags: 0,
  counts_by_category: {},
  top_error_codes: [],
  recent_incidents: list,
  diagnostics_dir: "/data/ors/diagnostics",
  global_incidents_path: "",
  global_events_path: "",
  summary_markdown_path: "",
  debug_prompt: "Look at my problems",
});

const calls = (items: AuditLogDTO[], total = items.length): AuditLogListResponse => ({
  items,
  total,
  limit: 25,
  offset: 0,
  has_more: total > items.length,
});

/** Shows the page with a made-up server. Returns every request. */
function open({ audit = calls([]), incidents = [] as unknown[] } = {}) {
  const requests: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("/api/v1/studio/diagnostics/summary")) return jsonResponse(problems(incidents));
    if (url === "/api/v1/studio/diagnostics/issues") return jsonResponse({ incident: { id: "inc-2" } }, 201);
    if (url.startsWith("/api/v1/servers")) return jsonResponse(makeServersResponse());
    if (url.startsWith("/api/v1/audit/export")) return new Response("id\n101\n", { status: 200 });
    if (url.startsWith("/api/v1/audit")) return jsonResponse(audit);
    return jsonResponse({}, 404);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LogsPage />
      <ToastViewport />
    </QueryClientProvider>
  );
  return requests;
}

/** Stands in for the live connection to the server. */
class FakeSource {
  static last: FakeSource;
  readonly listeners = new Map<string, (event: MessageEvent) => void>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSource.last = this;
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(name, listener);
  }
  close() {}
}
const print = (line: string) =>
  act(() =>
    FakeSource.last.listeners.get("server.stderr")?.(
      new MessageEvent("server.stderr", {
        data: JSON.stringify({ ts: "2026-12-28T12:00:00Z", server_id: "srv-1", server_slug: "github", line, seq: 1 }),
      })
    )
  );

const region = (name: string) => screen.findByRole("region", { name });
const unfold = (title: string) => fireEvent.click(screen.getByText(title, { selector: "summary, summary *" }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Logs & Audit: problems", () => {
  it("says what went wrong in plain words, and counts repeats instead of listing them", async () => {
    open({
      incidents: [
        incident(),
        incident({ id: "inc-2", ts: "2026-12-28T11:00:00Z" }),
        incident({ id: "inc-3", category: "http_error", title: "HTTP 400 POST /api/v1/x", message: "Invalid kind", severity: "warning", tool_name: "POST /api/v1/x", project_slug: null, suggested_fix: "" }),
        incident({ id: "inc-4", category: "slow_tool_call", title: "Slow MCP call", message: "Took 12000 ms", severity: "warning", tool_name: "arxiv__search", duration_ms: 12000 }),
        incident({ id: "inc-5", category: "something_new", title: "A title from later", message: "More" }),
      ],
    });
    const list = within(await region("Problems")).getByRole("list", { name: "Problems" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent("compile_manuscript failed");
    expect(rows[0]).toHaveTextContent("pandoc is not installed.");
    expect(rows[0]).toHaveTextContent("2 times");
    expect(rows[0]).toHaveTextContent("demo-study");
    expect(rows[1]).toHaveTextContent("The studio refused a request");
    expect(rows[1]).toHaveTextContent("Invalid kind");
    expect(rows[1]).not.toHaveTextContent("times");
    expect(rows[2]).toHaveTextContent("search took 12 s");
    expect(rows[3]).toHaveTextContent("A title from later");
    expect(screen.queryByText(/http_error|slow_tool_call|TOOL_MISSING/)).not.toBeInTheDocument();
  });

  it("keeps the technical facts one press away, with what to do on top", async () => {
    open({ incidents: [incident()] });
    fireEvent.click(await screen.findByRole("button", { name: /^compile_manuscript failed/ }));
    expect(screen.getByRole("button", { name: /^compile_manuscript failed/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Install pandoc.")).toBeInTheDocument();
    expect(screen.getByText("TOOL_MISSING")).toBeInTheDocument();
    expect(screen.getByText("local/lead-researcher")).toBeInTheDocument();
  });

  it("shows five, and the rest on request", async () => {
    open({ incidents: Array.from({ length: 8 }, (_, i) => incident({ id: `i${i}`, message: `Problem ${i}` })) });
    const problemsRegion = within(await region("Problems"));
    expect(problemsRegion.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(problemsRegion.getByRole("button", { name: "Show 3 more" }));
    expect(problemsRegion.getAllByRole("listitem")).toHaveLength(8);
  });

  it("writes down a problem that a person noticed", async () => {
    const requests = open();
    expect(await screen.findByText("No problems recorded.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More for problems" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Write down a problem" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("What happened"), { target: { value: "Table lost its footnotes" } });
    fireEvent.change(screen.getByLabelText("Details"), { target: { value: "On the literature page." } });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "bug_report" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === "POST")?.body).toEqual({
        title: "Table lost its footnotes",
        description: "On the literature page.",
        category: "bug_report",
        severity: "warning",
      })
    );
    await waitFor(() => expect(screen.queryByLabelText("What happened")).not.toBeInTheDocument());
  });
});

describe("Logs & Audit: calls", () => {
  it("lists calls and marks only the ones that did not work", async () => {
    open({
      audit: calls([
        makeAuditEntry(),
        makeAuditEntry({ id: 102, status: "denied", tool_name: "github__delete_repo" }),
        makeAuditEntry({ id: 103, status: "ok", tool_name: null, mcp_method: "tools/list", server_slug: null, agent_display_name: null, machine_display_name: null, actor_type: "admin_playground" }),
      ]),
    });
    const table = await screen.findByRole("table", { name: "Calls" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("create_issue");
    expect(rows[0]).toHaveTextContent("GitHub MCP");
    expect(rows[0]).toHaveTextContent("Cursor on MacBook Pro");
    expect(rows[0]).not.toHaveTextContent(/\bok\b/i);
    expect(rows[1]).toHaveTextContent("Refused");
    expect(rows[2]).toHaveTextContent("tools/list");
    expect(rows[2]).toHaveTextContent("You, in Tools Catalog");
    expect(screen.queryByRole("button", { name: /Next/ })).not.toBeInTheDocument();
  });

  it("filters, says so, and clears again", async () => {
    const requests = open({ audit: calls([makeAuditEntry()]) });
    await screen.findByRole("table", { name: "Calls" });
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Result"), { target: { value: "denied" } });
    await waitFor(() => expect(requests.some((r) => r.url.includes("status=denied"))).toBe(true));
    unfold("More filters");
    fireEvent.change(screen.getByLabelText("Server"), { target: { value: "github" } });
    fireEvent.change(screen.getByLabelText("Request type"), { target: { value: "tools/call" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "2026-12-31" } });
    await waitFor(() => {
      const url = decodeURIComponent(requests.at(-1)!.url);
      for (const part of ["status=denied", "server_slug=github", "mcp_method=tools/call", "since=2026-12-01T00:00:00Z", "until=2026-12-31T23:59:59Z"]) {
        expect(url).toContain(part);
      }
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Result")).toHaveValue("");
    expect(screen.getByLabelText("Server")).toHaveValue("");
  });

  it("saves the filtered calls as a file", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() }));
    const requests = open({ audit: calls([makeAuditEntry()]) });
    await screen.findByRole("table", { name: "Calls" });
    fireEvent.change(screen.getByLabelText("Result"), { target: { value: "ok" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the calls to a file" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "As a table (CSV)" }));
    await waitFor(() => {
      const url = requests.find((r) => r.url.startsWith("/api/v1/audit/export"))?.url;
      expect(url).toContain("format=csv");
      expect(url).toContain("status=ok");
    });
    vi.unstubAllGlobals();
  });

  it("pages only when there is more than one page", async () => {
    const requests = open({ audit: calls([makeAuditEntry()], 60) });
    expect(await screen.findByText("1 to 1 of 60")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(requests.at(-1)!.url).toContain("offset=25"));
  });

  it("opens one call: what was sent, and why it failed", async () => {
    open({ audit: calls([makeAuditEntry({ status: "error", error_code: "UPSTREAM_TIMEOUT" })]) });
    fireEvent.click(await screen.findByRole("button", { name: "create_issue" }));
    const dialog = await screen.findByRole("dialog", { name: "create_issue" });
    expect(dialog).toHaveTextContent("Failed");
    expect(dialog).toHaveTextContent("UPSTREAM_TIMEOUT");
    expect(within(dialog).getByTestId("redacted-args-json").textContent).toBe(
      JSON.stringify({ repo: "acme/app", token: "[REDACTED]" }, null, 2)
    );
    expect(dialog).toHaveTextContent("Secrets are blacked out.");
    expect(within(dialog).getByText("Details", { selector: "summary, summary *" }).closest("details")).not.toHaveAttribute("open");
  });

  it("says when there is nothing, without controls that do nothing", async () => {
    open();
    expect(await screen.findByText("No calls yet.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Result")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save the calls to a file" })).not.toBeInTheDocument();
  });
});

describe("Logs & Audit: live output", () => {
  it("is folded, and shows its controls when lines arrive", async () => {
    vi.stubGlobal("EventSource", FakeSource);
    sseStore.connect();
    open();
    const fold = (await screen.findByText("Live output", { selector: "summary, summary *" })).closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    unfold("Live output");
    expect(screen.getByTestId("live-sse-terminal")).toHaveTextContent("Nothing yet. Lines appear here as servers print them.");
    expect(screen.queryByLabelText("Search the output")).not.toBeInTheDocument();

    print("ready on port 9");
    expect(await screen.findByText("ready on port 9")).toBeInTheDocument();
    expect(screen.getByLabelText("Search the output")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Follow new lines" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    print("lost while paused");
    expect(screen.queryByText("lost while paused")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go on" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("ready on port 9")).not.toBeInTheDocument();
    sseStore.disconnect();
    vi.unstubAllGlobals();
  });
});
