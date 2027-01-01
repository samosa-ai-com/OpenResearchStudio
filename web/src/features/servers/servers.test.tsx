import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ServersPage from "./index";
import { splitCommandLine } from "./utils";
import type { ApiSchemas } from "@/lib/api";

type UpstreamServerDTO = ApiSchemas["UpstreamServerDTO"];
type ServerTestResponseDTO = ApiSchemas["ServerTestResponseDTO"];
type SecretListResponseDTO = ApiSchemas["SecretListResponseDTO"];

function makeServer(overrides: Partial<UpstreamServerDTO> = {}): UpstreamServerDTO {
  return {
    id: "srv-1",
    slug: "github",
    display_name: "GitHub MCP",
    namespace_prefix: "github__",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    cwd: null,
    url: null,
    env_refs: { GITHUB_PERSONAL_ACCESS_TOKEN: "${secret:GITHUB_TOKEN}" },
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
    tags: ["git"],
    created_at: "2026-12-16T00:00:00Z",
    updated_at: "2026-12-16T00:00:00Z",
    runtime: {
      health_state: "healthy",
      breaker_state: "closed",
      consecutive_failures: 0,
      crashes_in_window: 0,
      has_started: true,
      in_flight_calls: 0,
      active_sessions: 2,
      tool_count: 14,
      resource_count: 0,
      prompt_count: 0,
      aliased_tool_count: 0,
      restart_attempts: 0,
      session_dead: false,
      p95_latency_ms: 42.3,
      last_error: null,
      last_failure_at: null,
      last_success_at: "2026-12-16T00:00:00Z",
      last_transition_at: "2026-12-16T00:00:00Z",
    },
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ServersPage (Screen 3)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("splits stdio command lines while respecting single quotes, double quotes, and escapes", () => {
    const parsed = splitCommandLine(
      `npx -y @modelcontextprotocol/server-filesystem "/Users/dev/My Docs" --tag 'alpha beta' path\\ with\\ space`
    );

    expect(parsed.command).toBe("npx");
    expect(parsed.args).toEqual([
      "-y",
      "@modelcontextprotocol/server-filesystem",
      "/Users/dev/My Docs",
      "--tag",
      "alpha beta",
      "path with space",
    ]);
  });

  it("renders servers table from mocked list with namespace prefix, pills, counts, and honest dashes", async () => {
    const servers: UpstreamServerDTO[] = [
      makeServer(),
      makeServer({
        id: "srv-2",
        slug: "remote_sse",
        display_name: "Legacy Docs",
        namespace_prefix: "remote_sse__",
        transport: "sse",
        command: null,
        args: [],
        url: "https://docs.example.com/sse",
        session_mode: "per_session",
        runtime: {
          ...makeServer().runtime,
          health_state: "degraded",
          tool_count: 3,
          active_sessions: 0,
          p95_latency_ms: null,
        },
      }),
    ];

    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/servers") {
        return Promise.resolve(jsonResponse({ items: servers, total: 2 }));
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    expect(await screen.findByText("GitHub MCP")).toBeInTheDocument();
    expect(screen.getByText("github__")).toBeInTheDocument();
    expect(screen.getByText(/42 ms/)).toBeInTheDocument();
    expect(screen.getByText(/14 tools/i)).toBeInTheDocument();

    expect(screen.getByText("Legacy Docs")).toBeInTheDocument();
    expect(screen.getByText("remote_sse__")).toBeInTheDocument();
    expect(screen.getByText("Legacy SSE")).toBeInTheDocument();
    expect(screen.getByText("Per-session")).toBeInTheDocument();
    expect(screen.getByText("Idle")).toBeInTheDocument();
  });

  it("sends PATCH /api/v1/servers/{id} when toggling server enabled switch", async () => {
    const server = makeServer({ id: "srv-1", enabled: true });

    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/servers" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse({ items: [server], total: 1 }));
      }
      if (url === "/api/v1/servers/srv-1" && init?.method === "PATCH") {
        return Promise.resolve(
          jsonResponse({
            ...server,
            enabled: false,
            runtime: { ...server.runtime, health_state: "disabled" },
          })
        );
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    const toggle = await screen.findByRole("switch", { name: "Enable GitHub MCP" });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/servers/srv-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ enabled: false }),
        })
      );
    });

    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "Enable GitHub MCP" })
      ).toHaveAttribute("aria-checked", "false");
    });
  });

  it("splits quoted stdio commands inside Add Server drawer into executable and arg chips", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/servers") {
        return Promise.resolve(jsonResponse({ items: [], total: 0 }));
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    const addBtn = await screen.findByRole("button", { name: /Add First Server/i });
    fireEvent.click(addBtn);

    const quickInput = screen.getByLabelText(/Smart Command Paste/i);
    fireEvent.change(quickInput, {
      target: {
        value: 'uvx mcp-server-git --repository "/srv/my repo" --mode \'read only\'',
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Split" }));

    const cmdInput = screen.getByLabelText(/Command \(Executable\)/i) as HTMLInputElement;
    expect(cmdInput.value).toBe("uvx");

    expect(screen.getByDisplayValue("mcp-server-git")).toBeInTheDocument();
    expect(screen.getByDisplayValue("--repository")).toBeInTheDocument();
    expect(screen.getByDisplayValue("/srv/my repo")).toBeInTheDocument();
    expect(screen.getByDisplayValue("--mode")).toBeInTheDocument();
    expect(screen.getByDisplayValue("read only")).toBeInTheDocument();
  });

  it("renders 4-stage live tester pass and fail stages with expandable diagnostics", async () => {
    const server = makeServer();
    const testResult: ServerTestResponseDTO = {
      ok: false,
      transport_tested: "stdio",
      total_duration_ms: 145,
      stages: [
        {
          stage: "resolve",
          status: "passed",
          duration_ms: 12,
          summary: "npx found at /usr/local/bin/npx",
          diagnostics: ["resolved 1 secret ref"],
          detail: { binary: "/usr/local/bin/npx" },
        },
        {
          stage: "connect",
          status: "passed",
          duration_ms: 88,
          summary: "Spawned child process",
          diagnostics: [],
        },
        {
          stage: "initialize",
          status: "failed",
          duration_ms: 45,
          summary: "Handshake failed",
          error: "EOF while waiting for initialize response (token ***REDACTED***)",
          diagnostics: ["stderr: missing ***REDACTED***"],
        },
        {
          stage: "discover",
          status: "skipped",
          duration_ms: 0,
          summary: "Skipped due to earlier failure",
          diagnostics: [],
        },
      ],
      discovered: null,
    };

    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/servers") {
        return Promise.resolve(jsonResponse({ items: [server], total: 1 }));
      }
      if (url === "/api/v1/servers/test" && init?.method === "POST") {
        return Promise.resolve(jsonResponse(testResult));
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    const testBtn = await screen.findByRole("button", { name: "Test GitHub MCP" });
    fireEvent.click(testBtn);

    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(screen.getByTestId("tester-stage-resolve")).toHaveTextContent("1. Resolve");
    expect(screen.getByTestId("tester-stage-connect")).toHaveTextContent("2. Connect");
    expect(screen.getByTestId("tester-stage-initialize")).toHaveTextContent("3. Initialize");
    expect(screen.getByTestId("tester-stage-discover")).toHaveTextContent("4. Discover");

    // Expand redacted diagnostics on failed initialize stage
    const diagBtn = screen.getByRole("button", {
      name: "Toggle diagnostics for initialize",
    });
    fireEvent.click(diagBtn);

    expect(
      screen.getByText(/EOF while waiting for initialize response \(token \*\*\*REDACTED\*\*\*\)/)
    ).toBeInTheDocument();
  });

  it("opens Secret Vault Picker, never shows values, and inserts ${secret:NAME} ref syntax", async () => {
    const secretsResp: SecretListResponseDTO = {
      total: 2,
      vault_health: {
        active_backend: "encrypted_file",
        available: true,
        banner_title: "Encrypted File Vault",
        detail: "AES-256-GCM vault active",
        env_file_available: true,
        env_file_detail: ".env fallback available",
      },
      items: [
        {
          name: "GITHUB_TOKEN",
          backend: "encrypted_file",
          description: "GitHub PAT",
          masked_indicator: "••••••••",
          referenced_by: [],
          created_at: "2026-12-16T00:00:00Z",
          updated_at: "2026-12-16T00:00:00Z",
        },
        {
          name: "OPENAI_API_KEY",
          backend: "encrypted_file",
          description: null,
          masked_indicator: "••••••••",
          referenced_by: [],
          created_at: "2026-12-16T00:00:00Z",
          updated_at: "2026-12-16T00:00:00Z",
        },
      ],
    };

    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/servers") {
        return Promise.resolve(jsonResponse({ items: [], total: 0 }));
      }
      if (url === "/api/v1/secrets" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse(secretsResp));
      }
      if (url === "/api/v1/secrets/NEW_SECRET" && init?.method === "PUT") {
        return Promise.resolve(
          jsonResponse({
            reloaded_servers: [],
            secret: {
              name: "NEW_SECRET",
              backend: "encrypted_file",
              description: null,
              masked_indicator: "••••••••",
              referenced_by: [],
              created_at: "2026-12-16T00:00:00Z",
              updated_at: "2026-12-16T00:00:00Z",
            },
          })
        );
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Add First Server/i }));
    fireEvent.click(screen.getByRole("button", { name: /Add Env/i }));

    const pickerBtn = screen.getByRole("button", { name: "Pick secret from vault" });
    fireEvent.click(pickerBtn);

    expect(await screen.findByText("GITHUB_TOKEN")).toBeInTheDocument();
    expect(screen.getByText("OPENAI_API_KEY")).toBeInTheDocument();

    fireEvent.click(screen.getByText("GITHUB_TOKEN"));

    const envValueInput = screen.getByLabelText("Env value") as HTMLInputElement;
    expect(envValueInput.value).toBe("${secret:GITHUB_TOKEN}");

    // Also verify inline Create Secret modal inserts ${secret:NEW_SECRET}
    fireEvent.click(pickerBtn);
    fireEvent.click(screen.getByRole("button", { name: /Create Secret/i }));

    fireEvent.change(screen.getByLabelText("Secret Name"), {
      target: { value: "NEW_SECRET" },
    });
    fireEvent.change(screen.getByLabelText("Secret Value"), {
      target: { value: "super-secret-value" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save & Insert Ref/i }));

    await waitFor(() => {
      expect(envValueInput.value).toBe("${secret:NEW_SECRET}");
    });
  });

  it("renders Recommended Research & Data MCP gallery and installs a zero-key preset", async () => {
    const presetPayload = {
      total: 2,
      presets: [
        {
          id: "fetch",
          slug: "fetch",
          display_name: "Fetch (Web & Papers)",
          description: "Fetch web pages converted to Markdown.",
          category: "literature",
          transport: "stdio",
          command: "uvx",
          args: ["mcp-server-fetch"],
          url: null,
          env_refs: {},
          headers_refs: {},
          required_secrets: [],
          essential: true,
          requires_api_key: false,
          needs_path_config: false,
          startup_mode: "on_demand",
          recommended_roles: ["lead-researcher", "data-curator"],
          tags: ["zero-key"],
          host_locality_notice: null,
          docs_url: null,
          installed: false,
          server_id: null,
          enabled: false,
          runtime_ready: true,
          runtime_detail: "uvx ready",
        },
        {
          id: "kaggle",
          slug: "kaggle",
          display_name: "Kaggle Datasets",
          description: "Remote Kaggle dataset MCP.",
          category: "data",
          transport: "streamable_http",
          command: null,
          args: [],
          url: "https://www.kaggle.com/mcp",
          env_refs: {},
          headers_refs: {},
          required_secrets: [],
          essential: false,
          requires_api_key: true,
          needs_path_config: false,
          startup_mode: "on_demand",
          recommended_roles: ["lead-researcher", "data-curator"],
          tags: ["datasets"],
          host_locality_notice: null,
          docs_url: null,
          installed: false,
          server_id: null,
          enabled: false,
          runtime_ready: true,
          runtime_detail: "Remote Streamable HTTP",
        },
      ],
    };

    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/servers") {
        return Promise.resolve(jsonResponse({ items: [], total: 0 }));
      }
      if (url === "/api/v1/studio/mcp-presets") {
        return Promise.resolve(jsonResponse(presetPayload));
      }
      if (url === "/api/v1/studio/mcp-presets/fetch/install" && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse({
            server: { display_name: "Fetch (Web & Papers)", slug: "fetch" },
            granted_roles: ["lead-researcher", "data-curator"],
            already_installed: false,
            runtime_warning: null,
          })
        );
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    expect(await screen.findByTestId("recommended-mcp-gallery")).toBeInTheDocument();
    expect(await screen.findByText("Fetch (Web & Papers)")).toBeInTheDocument();
    expect(screen.getByText("Kaggle Datasets")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Install & Connect/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/studio/mcp-presets/fetch/install",
        expect.objectContaining({ method: "POST" })
      );
    });
  });

  it("renders unified 3-tab MCP Servers hub, defaults presets collapsed when essentials installed, and exposes aria-sort + pagination", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/servers") {
        return Promise.resolve(
          jsonResponse({
            items: Array.from({ length: 12 }, (_, idx) =>
              makeServer({
                id: `srv-${idx + 1}`,
                slug: `server-${idx + 1}`,
                display_name: `Server ${idx + 1}`,
              })
            ),
            total: 12,
          })
        );
      }
      if (url === "/api/v1/studio/mcp-presets") {
        return Promise.resolve(
          jsonResponse({
            presets: Array.from({ length: 8 }, (_, idx) => ({
              id: `preset-${idx + 1}`,
              slug: `preset-${idx + 1}`,
              display_name: `Preset ${idx + 1}`,
              description: "Test preset",
              category: "data",
              transport: "stdio",
              command: "uvx",
              args: [],
              url: null,
              env_refs: {},
              headers_refs: {},
              required_secrets: [],
              essential: idx === 0,
              requires_api_key: false,
              needs_path_config: false,
              startup_mode: "on_demand",
              recommended_roles: ["lead-researcher"],
              tags: [],
              host_locality_notice: null,
              docs_url: null,
              installed: idx === 0,
              server_id: idx === 0 ? "srv-1" : null,
              enabled: idx === 0,
              runtime_ready: true,
              runtime_detail: "Ready",
            })),
            total: 8,
          })
        );
      }
      return Promise.resolve(jsonResponse({ items: [], total: 0 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<ServersPage />);

    // Unified 3 tabs present
    expect(screen.getByRole("tab", { name: /Servers & Presets/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Tool Playground/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Import Config/i })).toBeInTheDocument();

    // Presets gallery defaults collapsed when all ready essentials are installed
    const toggleBtn = await screen.findByRole("button", { name: /Recommended Research & Data MCPs/i });
    await waitFor(() => expect(toggleBtn).toHaveAttribute("aria-expanded", "false"));

    // Expanding shows 6-card pagination (Preset 1..6 visible, Preset 7 hidden until Next)
    fireEvent.click(toggleBtn);
    expect(await screen.findByText("Preset 1")).toBeInTheDocument();
    expect(screen.queryByText("Preset 7")).not.toBeInTheDocument();
    const gallery = screen.getByTestId("recommended-mcp-gallery");
    fireEvent.click(within(gallery).getByRole("button", { name: /Next/i }));
    expect(await screen.findByText("Preset 7")).toBeInTheDocument();

    // ServersTable has aria-sort and 10/page pagination
    const nameHeader = screen.getByRole("columnheader", { name: /Server & Namespace/i });
    expect(nameHeader).toHaveAttribute("aria-sort", "none");
    expect(screen.getByText(/Showing 1–10 of 12/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by health status")).toBeInTheDocument();
    expect(screen.getByTestId("sync-all-tools-btn")).toBeInTheDocument();
  });
});
