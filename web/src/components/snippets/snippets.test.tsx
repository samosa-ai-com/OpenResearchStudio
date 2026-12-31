import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SnippetsPage from "./index";
import { AskViewport } from "@/components/ui/ask";
import * as clipboardLib from "@/lib/clipboard";
import type { ApiSchemas } from "@/lib/api";

type AgentListResponse = ApiSchemas["AgentListResponse"];
type AgentSnippetsResponseDTO = ApiSchemas["AgentSnippetsResponseDTO"];
type ServerTestResponseDTO = ApiSchemas["ServerTestResponseDTO"];

function makeSnippetsResponse(
  baseUrl = "http://127.0.0.1:8790",
  routeStyle: "unified" | "explicit" = "unified"
): AgentSnippetsResponseDTO {
  const endpointUrl =
    routeStyle === "explicit"
      ? `${baseUrl}/p/macbook-pro/cursor/mcp`
      : `${baseUrl}/mcp`;

  return {
    agent_id: "agent-1",
    agent_slug: "cursor",
    agent_display_name: "Cursor",
    machine_id: "machine-1",
    machine_slug: "macbook-pro",
    machine_display_name: "MacBook Pro",
    client_type: "cursor",
    base_url: baseUrl,
    endpoint_url: endpointUrl,
    explicit_endpoint_url: `${baseUrl}/p/macbook-pro/cursor/mcp`,
    sse_endpoint_url: `${baseUrl}/sse`,
    route_style: routeStyle,
    token_placeholder: "<YOUR_ORS_TOKEN>",
    active_token_prefix: "ors_k8x2p9q1",
    candidate_base_urls: [
      {
        label: "LAN IP",
        url: "http://192.168.1.24:8790",
        kind: "lan_ip",
      },
      {
        label: "mDNS (.local)",
        url: "http://devbox.local:8790",
        kind: "mdns",
      },
      {
        label: "Localhost",
        url: "http://127.0.0.1:8790",
        kind: "loopback",
      },
    ],
    snippets: [
      {
        id: "cursor",
        client: "cursor",
        variant: "remote_http",
        title: "Cursor",
        file_path_hint: "~/.cursor/mcp.json or .cursor/mcp.json",
        language: "json",
        content: JSON.stringify(
          {
            mcpServers: {
              "openresearchstudio": {
                url: endpointUrl,
                headers: {
                  Authorization: "Bearer <YOUR_ORS_TOKEN>",
                },
              },
            },
          },
          null,
          2
        ),
        notes: null,
      },
      {
        id: "claude_code",
        client: "claude_code",
        variant: "cli",
        title: "Claude Code CLI",
        file_path_hint: "Run in terminal (stores in ~/.claude.json)",
        language: "bash",
        content: `claude mcp add --transport http openresearchstudio ${endpointUrl} --header "Authorization: Bearer <YOUR_ORS_TOKEN>"`,
        notes: null,
      },
      {
        id: "claude_desktop_remote",
        client: "claude_desktop",
        variant: "remote_http",
        title: "Claude Desktop (Remote HTTP)",
        file_path_hint: "claude_desktop_config.json",
        language: "json",
        content: JSON.stringify(
          {
            mcpServers: {
              "openresearchstudio": {
                url: endpointUrl,
                headers: {
                  Authorization: "Bearer <YOUR_ORS_TOKEN>",
                },
              },
            },
          },
          null,
          2
        ),
        notes: null,
      },
      {
        id: "claude_desktop_stdio",
        client: "claude_desktop",
        variant: "stdio_connect",
        title: "Claude Desktop (Stdio via openresearchstudio connect)",
        file_path_hint: "claude_desktop_config.json",
        language: "json",
        content: JSON.stringify(
          {
            mcpServers: {
              "openresearchstudio": {
                command: "openresearchstudio",
                args: ["connect", "--url", endpointUrl],
                env: { ORS_TOKEN: "<YOUR_ORS_TOKEN>" },
              },
            },
          },
          null,
          2
        ),
        notes: "Pass ORS_TOKEN via env rather than --token in args.",
      },
      {
        id: "claude_desktop_uvx_proxy",
        client: "claude_desktop",
        variant: "stdio_uvx_proxy",
        title: "Claude Desktop (Stdio Fallback via uvx mcp-proxy)",
        file_path_hint: "claude_desktop_config.json (zero-install client machine fallback)",
        language: "json",
        content: JSON.stringify(
          {
            mcpServers: {
              "openresearchstudio": {
                command: "uvx",
                args: ["mcp-proxy", "--transport", "streamablehttp", endpointUrl],
                env: { API_ACCESS_TOKEN: "<YOUR_ORS_TOKEN>" },
              },
            },
          },
          null,
          2
        ),
        notes: null,
      },
      {
        id: "codex",
        client: "codex",
        variant: "toml",
        title: "Codex CLI",
        file_path_hint: "~/.codex/config.toml",
        language: "toml",
        content: `[mcp_servers.openresearchstudio]\nurl = "${endpointUrl}"\nbearer_token_env_var = "ORS_TOKEN"\n`,
        notes: null,
      },
      {
        id: "opencode",
        client: "opencode",
        variant: "json",
        title: "OpenCode",
        file_path_hint: "opencode.json or ~/.config/opencode/opencode.json",
        language: "json",
        content: JSON.stringify(
          {
            $schema: "https://opencode.ai/config.json",
            mcp: {
              "openresearchstudio": {
                type: "remote",
                url: endpointUrl,
                headers: {
                  Authorization: "Bearer <YOUR_ORS_TOKEN>",
                },
                enabled: true,
              },
            },
          },
          null,
          2
        ),
        notes: null,
      },
      {
        id: "curl",
        client: "curl",
        variant: "smoke_test",
        title: "Verify Smoke Test (curl)",
        file_path_hint: "Run in terminal to verify token & trigger live connection pulse",
        language: "bash",
        content: `curl -sS -X POST "${endpointUrl}" -H "Authorization: Bearer <YOUR_ORS_TOKEN>"`,
        notes: null,
      },
    ],
  };
}

function makeAgentsResponse(): AgentListResponse {
  return {
    total: 1,
    items: [
      {
        id: "agent-1",
        machine_id: "machine-1",
        machine_slug: "macbook-pro",
        machine_display_name: "MacBook Pro",
        slug: "cursor",
        display_name: "Cursor",
        client_type: "cursor",
        discovery_mode: "direct",
        enabled: true,
        pinned_tools: [],
        active_token_count: 1,
        effective_server_count: 2,
        effective_tool_count: 8,
        last_seen_at: null,
        created_at: "2026-12-16T00:00:00Z",
        updated_at: "2026-12-16T00:00:00Z",
      },
    ],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const WHERE = "Where does the agent run?";

function chooseAddress(text: RegExp) {
  const where = screen.getByLabelText<HTMLSelectElement>(WHERE);
  const option = within(where).getByRole<HTMLOptionElement>("option", { name: text });
  fireEvent.change(where, { target: { value: option.value } });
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

function installSnippetsFetchMock(options?: {
  tokens?: Array<Record<string, unknown>>;
  openToNetwork?: boolean;
}) {
  const tokenItems = options?.tokens ? [...options.tokens] : [];
  const agentsData = makeAgentsResponse();

  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      const parsed = new URL(urlStr, "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();

      if (parsed.pathname === "/api/v1/auth/status") {
        return jsonResponse({ authenticated: true, lan_mode_enabled: options?.openToNetwork });
      }

      if (parsed.pathname === "/api/v1/agents" && method === "GET") {
        return jsonResponse(agentsData);
      }

      if (parsed.pathname === "/api/v1/tokens" && method === "GET") {
        const active_count = tokenItems.filter((t) => t.status === "active").length;
        const revoked_count = tokenItems.filter((t) => t.status === "revoked").length;
        const expired_count = tokenItems.filter((t) => t.status === "expired").length;
        return jsonResponse({
          items: tokenItems,
          total: tokenItems.length,
          active_count,
          revoked_count,
          expired_count,
        });
      }

      const revokeMatch = /^\/api\/v1\/tokens\/([^/]+)\/revoke$/.exec(parsed.pathname);
      if (revokeMatch && method === "POST") {
        const tok = tokenItems.find((t) => t.id === revokeMatch[1]);
        if (tok) {
          tok.status = "revoked";
          tok.revoked_at = "2026-12-30T06:40:00Z";
          return jsonResponse(tok);
        }
        return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
      }

      if (parsed.pathname === "/api/v1/machines" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          display_name: string;
          slug: string;
          os_hint?: "macos" | "linux" | "windows" | "other";
          allowed_cidrs?: string[] | null;
          scaffold_default_roles?: boolean;
        };
        const newLead = {
          id: "agent-remote-lead",
          machine_id: "machine-remote-1",
          machine_slug: body.slug,
          machine_display_name: body.display_name,
          slug: "lead-researcher",
          display_name: "Lead Researcher",
          client_type: "custom" as const,
          discovery_mode: "direct" as const,
          enabled: true,
          pinned_tools: [],
          active_token_count: 0,
          effective_server_count: 2,
          effective_tool_count: 8,
          last_seen_at: null,
          created_at: "2026-12-30T06:40:00Z",
          updated_at: "2026-12-30T06:40:00Z",
        };
        agentsData.items.push(newLead);
        agentsData.total = agentsData.items.length;
        return jsonResponse(
          {
            id: "machine-remote-1",
            slug: body.slug,
            display_name: body.display_name,
            os_hint: body.os_hint ?? null,
            allowed_cidrs: body.allowed_cidrs ?? null,
            enabled: true,
            last_seen_at: null,
            created_at: "2026-12-30T06:40:00Z",
            updated_at: "2026-12-30T06:40:00Z",
            agent_count: 1,
            allowed_server_count: 2,
            agents: [newLead],
          },
          201
        );
      }

      if (
        parsed.pathname === "/api/v1/agents/agent-remote-lead/snippets" &&
        method === "GET"
      ) {
        const baseUrl =
          parsed.searchParams.get("base_url") ?? "http://127.0.0.1:8790";
        const routeStyle =
          parsed.searchParams.get("route_style") === "explicit"
            ? "explicit"
            : "unified";
        const resp = makeSnippetsResponse(baseUrl, routeStyle);
        return jsonResponse({
          ...resp,
          agent_id: "agent-remote-lead",
          agent_slug: "lead-researcher",
          agent_display_name: "Lead Researcher",
          machine_id: "machine-remote-1",
          machine_slug: "lab-macbook",
          machine_display_name: "Lab MacBook",
        });
      }

      if (
        parsed.pathname === "/api/v1/agents/agent-1/snippets" &&
        method === "GET"
      ) {
        const baseUrl =
          parsed.searchParams.get("base_url") ?? "http://127.0.0.1:8790";
        const routeStyle =
          parsed.searchParams.get("route_style") === "explicit"
            ? "explicit"
            : "unified";
        return jsonResponse(makeSnippetsResponse(baseUrl, routeStyle));
      }

      if (parsed.pathname === "/api/v1/servers/test" && method === "POST") {
        const result: ServerTestResponseDTO = {
          ok: true,
          transport_tested: "streamable_http",
          total_duration_ms: 38,
          stages: [
            {
              stage: "resolve",
              status: "passed",
              duration_ms: 2,
              summary: "URL resolved",
            },
            {
              stage: "connect",
              status: "passed",
              duration_ms: 12,
              summary: "Connected to gateway",
            },
            {
              stage: "initialize",
              status: "passed",
              duration_ms: 14,
              summary: "MCP initialize succeeded",
            },
            {
              stage: "discover",
              status: "passed",
              duration_ms: 10,
              summary: "Discovered 8 tools",
            },
          ],
        };
        return jsonResponse(result);
      }

      return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    });
}

describe("Connect Agent", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("has a ready text for each agent", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    await screen.findByRole("tab", { name: "Cursor" });
    const text = (title: string) => screen.getByLabelText(`${title} config snippet`).textContent;
    const show = (tab: string) => fireEvent.click(screen.getByRole("tab", { name: tab }));

    expect(text("Cursor")).toContain("http://127.0.0.1:8790/mcp");
    expect(text("Cursor")).toContain("<YOUR_ORS_TOKEN>");

    show("Claude Code");
    expect(text("Claude Code CLI")).toContain(
      "claude mcp add --transport http openresearchstudio"
    );

    show("Codex");
    expect(text("Codex CLI")).toContain("[mcp_servers.openresearchstudio]");
    expect(text("Codex CLI")).toContain('bearer_token_env_var = "ORS_TOKEN"');

    show("OpenCode");
    expect(text("OpenCode")).toContain('"type": "remote"');
    expect(text("OpenCode")).toContain('"enabled": true');

    show("Claude Desktop");
    expect(text("Claude Desktop (Remote HTTP)")).toContain('"url": "http://127.0.0.1:8790/mcp"');
    const way = screen.getByLabelText("How it connects");
    fireEvent.change(way, { target: { value: "stdio_connect" } });
    const viaOrs = text("Claude Desktop (Stdio via openresearchstudio connect)");
    expect(viaOrs).toContain('"command": "openresearchstudio"');
    expect(viaOrs).toContain("ORS_TOKEN");
    fireEvent.change(way, { target: { value: "stdio_uvx_proxy" } });
    const viaUvx = text("Claude Desktop (Stdio Fallback via uvx mcp-proxy)");
    expect(viaUvx).toContain('"command": "uvx"');
    expect(viaUvx).toContain("mcp-proxy");
  });

  it("puts the chosen address into the text, and refuses one that cannot work", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);
    await screen.findByRole("tab", { name: "Cursor" });
    const text = () => screen.getByLabelText("Cursor config snippet").textContent;

    chooseAddress(/192\.168\.1\.24:8790/);
    await waitFor(() => expect(text()).toContain("http://192.168.1.24:8790/mcp"));

    fireEvent.click(screen.getByLabelText("Put the device and role in the address"));
    await waitFor(() =>
      expect(text()).toContain("http://192.168.1.24:8790/p/macbook-pro/cursor/mcp")
    );

    const own = screen.getByLabelText("Address of the studio");
    fireEvent.change(own, { target: { value: "studio.lab" } });
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    expect(screen.getByRole("alert")).toHaveTextContent("must start with http:// or https://");

    fireEvent.change(own, { target: { value: "https://studio.lab/" } });
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    await waitFor(() => expect(text()).toContain("https://studio.lab/p/macbook-pro/cursor/mcp"));
    expect(screen.getByLabelText(WHERE)).toHaveDisplayValue("At https://studio.lab");
  });

  it("says when other computers cannot reach the studio", async () => {
    installSnippetsFetchMock({ openToNetwork: false });
    renderWithQuery(<SnippetsPage />);
    await screen.findByLabelText(WHERE);
    expect(screen.queryByText(/Other computers cannot reach/)).not.toBeInTheDocument();
    chooseAddress(/192\.168\.1\.24:8790/);
    expect(await screen.findByText(/Other computers cannot reach/)).toBeInTheDocument();
    chooseAddress(/On this computer/);
    await waitFor(() =>
      expect(screen.queryByText(/Other computers cannot reach/)).not.toBeInTheDocument()
    );
  });

  it("keeps a token in the browser and copies it only when asked", async () => {
    const fetchSpy = installSnippetsFetchMock();
    const copySpy = vi
      .spyOn(clipboardLib, "copyToClipboard")
      .mockResolvedValue({ ok: true, method: "clipboard" });
    renderWithQuery(<SnippetsPage />);

    const secret = "ors_remote_secret_123456";
    fireEvent.change(await screen.findByLabelText("Token (stays in this browser)"), {
      target: { value: secret },
    });
    expect(screen.getByLabelText("Cursor config snippet").textContent).toContain(secret);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(1));
    expect(copySpy.mock.calls[0][0]).toContain(secret);

    chooseAddress(/devbox\.local:8790/);
    await waitFor(() =>
      expect(screen.getByLabelText("Cursor config snippet").textContent).toContain(
        "http://devbox.local:8790/mcp"
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(2));
    const message = copySpy.mock.calls[1][0];
    expect(message).not.toContain(secret);
    for (const part of [
      "http://devbox.local:8790/mcp",
      "serverUrl",
      "httpUrl",
      "claude mcp add",
      "config.toml",
      "studio__read_artifact",
      "studio__run_project_job",
      "studio__compile_manuscript",
    ]) {
      expect(message).toContain(part);
    }

    fireEvent.click(screen.getByRole("button", { name: "Copy message with token" }));
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(3));
    expect(copySpy.mock.calls[2][0]).toContain(secret);

    for (const [url] of fetchSpy.mock.calls) expect(String(url)).not.toContain(secret);
  });

  it("creates a token for the chosen time and shows it once", async () => {
    const fetchSpy = installSnippetsFetchMock();
    const answer = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) =>
      String(input) === "/api/v1/agents/agent-1/tokens" && init?.method === "POST"
        ? jsonResponse({
            token: "ors_new_secret",
            token_record: { label: "my-laptop", token_prefix: "ors_new", expires_at: null },
            warning: "",
          })
        : answer(input, init)
    );
    renderWithQuery(<SnippetsPage />);

    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "my-laptop" } });
    fireEvent.change(screen.getByLabelText("Works for"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    expect(await screen.findByTestId("generated-token-value")).toHaveTextContent("ors_new_secret");
    const call = fetchSpy.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ label: "my-laptop", ttl_days: 30 });
    expect(screen.getByLabelText("Cursor config snippet").textContent).toContain("ors_new_secret");

    fireEvent.click(screen.getByRole("button", { name: "Create another" }));
    await waitFor(() =>
      expect(screen.queryByTestId("generated-token-value")).not.toBeInTheDocument()
    );
  });

  it("tests the connection from here", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Terminal test" }));
    fireEvent.click(screen.getByRole("button", { name: "Test from here" }));
    expect(await screen.findByText("It works. Discovered 8 tools")).toBeInTheDocument();
  });

  it("warns about a token used from another computer, and revokes just that one", async () => {
    const fetchSpy = installSnippetsFetchMock({
      tokens: [
        {
          id: "tok-laptop",
          agent_id: "agent-1",
          agent_slug: "lead-researcher",
          agent_display_name: "Lead Researcher",
          agent_enabled: true,
          machine_id: "machine-local",
          machine_slug: "local",
          machine_display_name: "Local Workstation",
          machine_enabled: true,
          label: "laptop",
          token_prefix: "ors_test1234",
          expires_at: null,
          revoked_at: null,
          last_used_at: "2026-12-30T06:33:47Z",
          last_ip: "100.64.0.42",
          created_at: "2026-12-29T00:00:00Z",
          status: "active",
          call_count: 13,
          is_remote_device: false,
        },
      ],
    });

    renderWithQuery(
      <>
        <SnippetsPage />
        <AskViewport />
      </>
    );

    const panel = await screen.findByTestId("connected-agents-panel");
    expect(await screen.findByText("ors_test1234")).toBeInTheDocument();
    expect(panel.textContent).toContain("Tailscale");
    expect(panel.textContent).toContain("Used from another computer");

    fireEvent.click(screen.getByRole("button", { name: "Actions for token laptop" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Revoke" }));
    const question = await screen.findByRole("alertdialog", { name: 'Revoke token "laptop"?' });
    fireEvent.click(within(question).getByRole("button", { name: "Revoke" }));

    await waitFor(() => {
      const revokeCall = fetchSpy.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/tokens/tok-laptop/revoke" &&
          init?.method === "POST"
      );
      expect(revokeCall).toBeTruthy();
    });

    expect(await screen.findByText("None at the moment.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 old connection" }));
    expect(screen.getByText("revoked")).toBeInTheDocument();
  });

  it("adds another computer with the built-in roles, and goes on with it", async () => {
    const fetchSpy = installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Change role or device" }));
    fireEvent.click(screen.getByRole("button", { name: "Add device" }));
    fireEvent.change(screen.getByLabelText("Device name"), { target: { value: "Lab MacBook" } });
    fireEvent.change(screen.getByLabelText("Only allow these network addresses"), {
      target: { value: "100.64.0.0/10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add device" }));

    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/machines" && init?.method === "POST"
      );
      expect(postCall).toBeTruthy();
      expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
        display_name: "Lab MacBook",
        slug: "lab-macbook",
        os_hint: "macos",
        allowed_cidrs: ["100.64.0.0/10"],
        enabled: true,
        scaffold_default_roles: true,
      });
    });

    expect(await screen.findByLabelText("Device")).toHaveValue("machine-remote-1");
  });
});
