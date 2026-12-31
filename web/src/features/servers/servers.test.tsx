import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ServersPage from "./index";
import { AskViewport } from "@/components/ui/ask";
import { joinCommandLine, splitCommandLine } from "./utils";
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
      <QueryClientProvider client={client}>
        {ui}
        <AskViewport />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function openMenu(menu: string, action: string) {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  fireEvent.click(screen.getByRole("menuitem", { name: action }));
}

describe("Upstream Tools", () => {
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

  it("writes a command back so that it splits into the same parts", () => {
    const args = [
      "-y",
      "",
      "/My Docs/a b",
      "it's",
      'say "hi"',
      `both ' and "`,
      "C:\\data\\new",
      "C:\\My Docs\\",
      "back\\'slash",
      "${secret:TOKEN}",
      "*",
    ];
    expect(splitCommandLine(joinCommandLine("npx", args))).toEqual({ command: "npx", args });
    expect(joinCommandLine("npx", ["-y", "@scope/server", "/data"])).toBe(
      "npx -y @scope/server /data"
    );
    // Typed by hand on Windows
    expect(splitCommandLine('C:\\tools\\run.exe "D:\\My Data"')).toEqual({
      command: "C:\\tools\\run.exe",
      args: ["D:\\My Data"],
    });
  });

  it("lists servers in a line each and only speaks up when something is wrong", async () => {
    const runtime = makeServer().runtime;
    const servers: UpstreamServerDTO[] = [
      makeServer(),
      makeServer({
        id: "srv-2",
        slug: "docs",
        display_name: "Broken Docs",
        runtime: { ...runtime, health_state: "failed", last_error: "Program not found" },
      }),
      makeServer({
        id: "srv-3",
        slug: "idle",
        display_name: "Idle Server",
        runtime: { ...runtime, health_state: "unknown", tool_count: 0 },
      }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input) === "/api/v1/servers"
            ? jsonResponse({ items: servers, total: 3 })
            : jsonResponse({}, 404)
        )
      )
    );
    renderWithQuery(<ServersPage />);

    const row = (name: string) => screen.getByText(name).closest("li")!;
    expect(await screen.findByText("GitHub MCP")).toBeInTheDocument();
    expect(row("GitHub MCP")).toHaveTextContent("14 tools");
    expect(row("Broken Docs")).toHaveTextContent("Not working");
    expect(row("Broken Docs")).toHaveTextContent("Program not found");
    expect(row("Idle Server").textContent).toBe("Idle Server");
  });

  it("switches a server off", async () => {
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

    const toggle = await screen.findByRole("switch", { name: "Use GitHub MCP" });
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
        screen.getByRole("switch", { name: "Use GitHub MCP" })
      ).toHaveAttribute("aria-checked", "false");
    });
  });

  it("adds a server from a name and one command line", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/servers") {
        return Promise.resolve(
          init?.method === "POST"
            ? jsonResponse(makeServer(), 201)
            : jsonResponse({ items: [], total: 0 })
        );
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithQuery(<ServersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Add server" }));
    const form = screen.getByRole("dialog", { name: "Add server" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "My Repo" } });
    fireEvent.change(within(form).getByLabelText("Command that starts it"), {
      target: { value: 'uvx mcp-server-git --repository "/srv/my repo" --mode \'read only\'' },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Add server" }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true)
    );
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect(JSON.parse(String(init.body))).toMatchObject({
      display_name: "My Repo",
      slug: "my-repo",
      transport: "stdio",
      command: "uvx",
      args: ["mcp-server-git", "--repository", "/srv/my repo", "--mode", "read only"],
      grant_roles: ["lead-researcher", "data-curator"],
      session_mode: "shared_pool",
      startup_mode: "eager",
    });
  });

  it("keeps everything else as it was when one thing is edited", async () => {
    const server = makeServer({ args: ["odd\\", "a  b"], cwd: "/srv", max_sessions: 3 });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(
        init?.method === "PATCH"
          ? jsonResponse(server)
          : String(input) === "/api/v1/servers"
            ? jsonResponse({ items: [server], total: 1 })
            : jsonResponse({}, 404)
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    renderWithQuery(<ServersPage />);

    await screen.findByText("GitHub MCP");
    openMenu("Actions for GitHub MCP", "Edit");
    const form = screen.getByRole("dialog", { name: "Edit GitHub MCP" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "GitHub" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true)
    );
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === "PATCH")!;
    expect(JSON.parse(String(init.body))).toEqual({
      display_name: "GitHub",
      slug: "github",
      transport: "stdio",
      enabled: true,
      tags: ["git"],
      session_mode: "shared_pool",
      startup_mode: "eager",
      restart_policy: "on_failure",
      max_sessions: 3,
      ping_interval_s: 30,
      request_timeout_s: 60,
      accept_encoding_identity: false,
      command: "npx",
      args: ["odd\\", "a  b"],
      cwd: "/srv",
      env_refs: { GITHUB_PERSONAL_ACCESS_TOKEN: "${secret:GITHUB_TOKEN}" },
    });
  });

  it("says how far a test got and why it stopped", async () => {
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

    await screen.findByText("GitHub MCP");
    openMenu("Actions for GitHub MCP", "Test");

    expect(await screen.findByText("It does not work")).toBeInTheDocument();
    const stage = (id: string) => within(screen.getByTestId(`tester-stage-${id}`));
    expect(stage("resolve").getByLabelText("Passed")).toBeInTheDocument();
    expect(stage("connect").getByLabelText("Passed")).toBeInTheDocument();
    expect(stage("discover").getByLabelText("Skipped")).toBeInTheDocument();
    expect(stage("initialize").getByLabelText("Failed")).toBeInTheDocument();
    expect(
      stage("initialize").getByText(
        /EOF while waiting for initialize response \(token \*\*\*REDACTED\*\*\*\)/
      )
    ).toBeInTheDocument();
    fireEvent.click(stage("initialize").getByRole("button", { name: /Details/ }));
    expect(stage("initialize").getByText(/stderr: missing \*\*\*REDACTED/)).toBeInTheDocument();
  });

  it("puts a reference to a stored secret into the form, never the secret", async () => {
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

    fireEvent.click(await screen.findByRole("button", { name: "Add server" }));
    fireEvent.click(screen.getByRole("button", { name: "Add key or setting" }));

    const pickerBtn = screen.getByRole("button", { name: "Pick secret from vault" });
    fireEvent.click(pickerBtn);

    expect(await screen.findByText("GITHUB_TOKEN")).toBeInTheDocument();
    expect(screen.getByText("OPENAI_API_KEY")).toBeInTheDocument();

    fireEvent.click(screen.getByText("GITHUB_TOKEN"));

    const envValueInput = screen.getByLabelText("Setting value") as HTMLInputElement;
    expect(envValueInput.value).toBe("${secret:GITHUB_TOKEN}");

    // Also verify inline Create Secret modal inserts ${secret:NEW_SECRET}
    fireEvent.click(pickerBtn);
    fireEvent.click(screen.getByRole("button", { name: "Store a new one" }));

    const vault = within(screen.getByRole("dialog", { name: "Store a secret" }));
    fireEvent.change(vault.getByLabelText("Name"), {
      target: { value: "NEW_SECRET" },
    });
    fireEvent.change(vault.getByLabelText("Secret"), {
      target: { value: "super-secret-value" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save and use" }));

    await waitFor(() => {
      expect(envValueInput.value).toBe("${secret:NEW_SECRET}");
    });
  });

  it("suggests servers, adds one that needs nothing, and opens the form for one that does", async () => {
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
    expect(screen.getByTestId("mcp-preset-fetch")).toHaveTextContent("Fetch (Web & Papers)");

    fireEvent.click(screen.getByRole("button", { name: "Add Fetch (Web & Papers)" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/studio/mcp-presets/fetch/install",
        expect.objectContaining({ method: "POST" })
      );
    });

    expect(screen.getByText("Needs an API key")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Set up Kaggle Datasets" }));
    const form = screen.getByRole("dialog", { name: "Add Kaggle Datasets" });
    expect(within(form).getByLabelText("Address")).toHaveValue("https://www.kaggle.com/mcp");
  });
});
