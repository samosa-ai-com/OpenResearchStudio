import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppShell from "@/features/shell";
import DashboardPage from "./index";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

function renderWithShell(initialPath = "/") {
  const queryClient = makeQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/" element={<AppShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="servers" element={<div>Servers Page</div>} />
            <Route path="tools" element={<div>Tools Page</div>} />
            <Route path="clients" element={<div>Clients Page</div>} />
            <Route path="snippets" element={<div>Snippets Page</div>} />
            <Route path="logs" element={<div>Logs Page</div>} />
            <Route path="settings" element={<div>Settings Page</div>} />
            <Route path="import" element={<div>Import Page</div>} />
            <Route path="setup" element={<div>Setup Page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const BASE_AUTH_LOOPBACK = {
  auth_mode: "loopback_unlocked",
  authenticated: true,
  lan_mode_enabled: false,
  password_set: false,
  password_updated_at: null,
  session: null,
  setup_completed: true,
};

const BASE_READYZ = {
  status: "ok",
  db: "ok",
  vault: "ok",
  upstreams: {
    healthy: 2,
    degraded: 0,
    failed: 1,
    enabled: 3,
  },
};

const BASE_OVERVIEW = {
  kpis: {
    upstreams_healthy: 2,
    upstreams_enabled: 3,
    upstreams_total: 3,
    active_sessions: 4,
    machines_total: 2,
    agents_total: 3,
    calls_24h: 128,
    errors_24h: 3,
    denied_24h: 1,
    error_rate_24h: 0.0234,
  },
  sparkline_24h: [
    { hour_utc: "2026-12-16T21:00:00Z", total: 40, errors: 1, denied: 0, error_rate: 0.025 },
    { hour_utc: "2026-12-16T22:00:00Z", total: 88, errors: 2, denied: 1, error_rate: 0.022 },
  ],
  host_locality_notice:
    "Filesystem-type MCP servers run on the gateway host and operate on the gateway host's files.",
  topology: {
    machines: [
      {
        id: "m1",
        slug: "macbook-pro",
        display_name: "MacBook Pro",
        enabled: true,
        agents: [
          {
            id: "a1",
            slug: "cursor",
            display_name: "Cursor IDE",
            client_type: "cursor",
            discovery_mode: "direct",
            enabled: true,
            last_seen_at: "2026-12-16T22:30:00Z",
          },
        ],
      },
    ],
    servers: [
      {
        id: "s1",
        slug: "filesystem",
        display_name: "Local Filesystem",
        transport: "stdio",
        enabled: true,
        health_state: "healthy",
        tool_count: 11,
      },
      {
        id: "s2",
        slug: "github-mcp",
        display_name: "GitHub MCP",
        transport: "streamable_http",
        enabled: true,
        health_state: "failed",
        tool_count: 14,
      },
    ],
    edges: [
      {
        agent_id: "a1",
        server_id: "s1",
        allowed_tool_count: 8,
      },
    ],
  },
  attention_queue: [
    {
      kind: "server_failed",
      severity: "error",
      title: "GitHub MCP circuit open",
      message: "Upstream crashed 5 times in 60s.",
      target_type: "server",
      target_id: "s2",
      action_hint: "Check token secret and restart server",
    },
  ],
  recent_calls: [
    {
      id: 101,
      ts: "2026-12-16T22:45:00Z",
      actor_type: "agent",
      agent_id: "a1",
      agent_display_name: "Cursor IDE",
      machine_id: "m1",
      machine_display_name: "MacBook Pro",
      mcp_method: "tools/call",
      server_slug: "filesystem",
      tool_name: "read_file",
      status: "ok",
      duration_ms: 19,
      error_code: null,
      redacted_args: '{"path":"/srv/app/README.md"}',
      token_prefix: "ors_abcd",
      client_ip: "127.0.0.1",
    },
  ],
};

describe("Dashboard & AppShell (T-M4-02)", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    if (typeof window.ResizeObserver === "undefined") {
      window.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Shows the page with a made-up answer. Returns the calls that change something. */
  function openStatus(overview: unknown = BASE_OVERVIEW, extra: Record<string, unknown> = {}) {
    const posts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") posts.push(url);
        for (const [path, body] of Object.entries({
          "/api/v1/auth/status": BASE_AUTH_LOOPBACK,
          "/readyz": BASE_READYZ,
          "/api/v1/overview": overview,
          ...extra,
        })) {
          if (url.includes(path)) return Promise.resolve(jsonResponse(body));
        }
        return Promise.resolve(jsonResponse({}, 404));
      })
    );
    renderWithShell("/");
    return posts;
  }
  const section = (name: string) => screen.findByRole("region", { name });

  it("starts with what needs a person, in plain words", async () => {
    const posts = openStatus(BASE_OVERVIEW, { "/api/v1/servers/s2/restart": {} });
    const needs = await section("Needs attention");
    const rows = within(needs).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("GitHub MCP is not working");
    expect(within(rows[0]).getByRole("link", { name: "Open Upstream Tools" })).toHaveAttribute("href", "/servers");
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Restart GitHub MCP" }));
    await waitFor(() => expect(posts.some((url) => url.endsWith("/api/v1/servers/s2/restart"))).toBe(true));
  });

  it("also finds a broken server that the server did not report, but leaves one alone that was switched off", async () => {
    const { topology } = BASE_OVERVIEW;
    openStatus({
      ...BASE_OVERVIEW,
      attention_queue: [
        {
          kind: "lazy_discovery_recommended",
          severity: "warning",
          title: "Cursor IDE sees 55 tools",
          message: "Switching to lazy_bm25 reduces prompt schema overhead.",
          target_type: "agent",
          target_id: "a1",
          action_hint: "enable_lazy_bm25",
        },
      ],
      topology: {
        ...topology,
        servers: [
          { ...topology.servers[0], enabled: false, health_state: "disabled" },
          { ...topology.servers[1], health_state: "degraded" },
        ],
      },
    });
    const rows = within(await section("Needs attention")).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Cursor IDE gets many tools at once");
    expect(rows[0]).toHaveTextContent('It works better when it searches for them. Choose that in the settings of the role.');
    expect(within(rows[0]).getByRole("link", { name: "Open Access & Roles" })).toHaveAttribute("href", "/clients");
    expect(rows[1]).toHaveTextContent("GitHub MCP is unstable");
    expect(screen.queryByText(/bm25/)).not.toBeInTheDocument();
  });

  it("says one short thing when all is well", async () => {
    openStatus({
      ...BASE_OVERVIEW,
      attention_queue: [],
      topology: { ...BASE_OVERVIEW.topology, servers: [BASE_OVERVIEW.topology.servers[0]] },
    });
    expect(await screen.findByText("Nothing needs you here.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Needs attention" })).not.toBeInTheDocument();
  });

  it("sums up a day in words and does not invent missing numbers", async () => {
    openStatus({ ...BASE_OVERVIEW, kpis: { ...BASE_OVERVIEW.kpis, active_sessions: undefined } });
    const day = await section("Last 24 hours");
    expect(day).toHaveTextContent("128 calls, 3 failed, 1 refused");
    expect(within(day).getByRole("img", { name: "Calls per hour in the last 24 hours" })).toBeInTheDocument();
    expect(screen.getByText("3 servers on, 2 running")).toBeInTheDocument();
    expect(screen.queryByText(/open connection/)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined|NaN|—/)).not.toBeInTheDocument();
  });

  it("lists who can use what, without having to hover", async () => {
    openStatus();
    const who = (await screen.findByText("Who can use what", { selector: "summary" })).closest("details")!;
    expect(who).not.toHaveAttribute("open");
    expect(within(who).getByText("Cursor IDE").closest("li")).toHaveTextContent("Local Filesystem (8 tools)");
    expect(who).toHaveTextContent("MacBook Pro");
  });

  it("lists recent calls and marks only the ones that went wrong", async () => {
    const call = BASE_OVERVIEW.recent_calls[0];
    openStatus({
      ...BASE_OVERVIEW,
      recent_calls: [
        call,
        { ...call, id: 102, tool_name: "write_file", status: "denied" },
        { ...call, id: 103, tool_name: "list_dir", status: "timeout", actor_type: "admin_playground", agent_display_name: null, machine_display_name: null },
      ],
    });
    const rows = within(await section("Recent calls")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("read_file");
    expect(rows[0]).toHaveTextContent("Local Filesystem");
    expect(rows[0]).toHaveTextContent("Cursor IDE on MacBook Pro");
    expect(rows[0]).not.toHaveTextContent(/\bok\b/i);
    expect(rows[1]).toHaveTextContent("Refused");
    expect(rows[2]).toHaveTextContent("Took too long");
    expect(rows[2]).toHaveTextContent("You, in Tools Catalog");
    expect(screen.getByRole("link", { name: "All calls" })).toHaveAttribute("href", "/logs");
  });

  it("shows what the studio's computer has left", async () => {
    openStatus(BASE_OVERVIEW, {
      "/api/v1/studio/hub/host-resources": {
        cpu_cores_logical: 8,
        ram_free_gb: 12.3,
        ram_total_gb: 32,
        gpus: [],
        disks: [{ path: "/data/ors", free_gb: 100, total_gb: 500 }],
      },
    });
    const computer = await section("The studio's computer");
    await waitFor(() => expect(computer).toHaveTextContent("8 processors"));
    expect(computer).toHaveTextContent("12.3 of 32 GB memory free");
    expect(computer).toHaveTextContent("100 GB disk space free");
    expect(computer).toHaveTextContent("Servers that read files use the files here, not those on an agent's own computer.");
  });

  it("renders Admin Login gate when unauthenticated and surfaces rate-limit error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/v1/auth/status")) {
          return Promise.resolve(
            jsonResponse({
              auth_mode: "unauthenticated",
              authenticated: false,
              lan_mode_enabled: true,
              password_set: true,
              password_updated_at: "2026-12-16T20:00:00Z",
              session: null,
              setup_completed: true,
            })
          );
        }
        if (url.includes("/api/v1/auth/login")) {
          return Promise.resolve(
            jsonResponse(
              {
                error: {
                  code: "RATE_LIMITED",
                  message: "Too many failed attempts",
                  details: { retry_after_s: 42 },
                },
              },
              429
            )
          );
        }
        return Promise.resolve(jsonResponse({}, 404));
      })
    );

    renderWithShell("/");

    const passwordInput = await screen.findByLabelText(/Admin Password/i);
    expect(screen.getByText(/Admin Sign In/i)).toBeInTheDocument();

    fireEvent.change(passwordInput, { target: { value: "wrong-pass" } });
    fireEvent.click(screen.getByRole("button", { name: /Sign In/i }));

    expect(
      await screen.findByText(/Too many failed attempts\. Try again in 42s\./i)
    ).toBeInTheDocument();
  });

  it("opens Cmd+K palette and filters mocked server, tool, machine, and agent lists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/v1/auth/status")) {
          return Promise.resolve(jsonResponse(BASE_AUTH_LOOPBACK));
        }
        if (url.includes("/readyz")) {
          return Promise.resolve(jsonResponse(BASE_READYZ));
        }
        if (url.includes("/api/v1/overview")) {
          return Promise.resolve(jsonResponse(BASE_OVERVIEW));
        }
        if (url.includes("/api/v1/servers")) {
          return Promise.resolve(
            jsonResponse({
              items: [
                {
                  id: "s1",
                  slug: "filesystem",
                  display_name: "Local Filesystem",
                  transport: "stdio",
                  enabled: true,
                  runtime: { health_state: "healthy" },
                },
                {
                  id: "s2",
                  slug: "github-mcp",
                  display_name: "GitHub MCP",
                  transport: "streamable_http",
                  enabled: true,
                  runtime: { health_state: "failed" },
                },
              ],
              total: 2,
            })
          );
        }
        if (url.includes("/api/v1/tools")) {
          return Promise.resolve(
            jsonResponse({
              items: [
                {
                  exposed_name: "filesystem__read_file",
                  original_name: "read_file",
                  full_namespaced_name: "filesystem__read_file",
                  server_slug: "filesystem",
                },
              ],
              total: 1,
              limit: 100,
              offset: 0,
              has_more: false,
            })
          );
        }
        if (url.includes("/api/v1/machines")) {
          return Promise.resolve(
            jsonResponse({
              items: [
                {
                  id: "m1",
                  slug: "macbook-pro",
                  display_name: "MacBook Pro",
                  agent_count: 1,
                },
              ],
              total: 1,
            })
          );
        }
        if (url.includes("/api/v1/agents")) {
          return Promise.resolve(
            jsonResponse({
              items: [
                {
                  id: "a1",
                  slug: "cursor",
                  display_name: "Cursor IDE",
                  machine_slug: "macbook-pro",
                  client_type: "cursor",
                  effective_tool_count: 8,
                },
              ],
              total: 1,
            })
          );
        }
        if (url === "/api/v1/studio/projects") {
          return Promise.resolve(jsonResponse({ projects: [] }));
        }
        return Promise.resolve(jsonResponse({}, 404));
      })
    );

    renderWithShell("/");

    await screen.findByRole("heading", { name: "Gateway Status" });

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    const dialog = await screen.findByRole("dialog", { name: /Command palette/i });
    const searchInput = within(dialog).getByPlaceholderText(
      /Jump to project, studio page, server, tool, or device/i
    );
    expect(searchInput).toBeInTheDocument();

    await waitFor(() => {
      expect(within(dialog).getByText("Local Filesystem")).toBeInTheDocument();
      expect(within(dialog).getByText("Cursor IDE")).toBeInTheDocument();
    });

    fireEvent.change(searchInput, { target: { value: "github" } });

    await waitFor(() => {
      expect(within(dialog).getByText("GitHub MCP")).toBeInTheDocument();
      expect(within(dialog).queryByText("Local Filesystem")).not.toBeInTheDocument();
    });
  });
});
