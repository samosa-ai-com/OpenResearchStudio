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
import SnippetsPage, { SnippetDrawer } from "./index";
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
}) {
  const tokenItems = options?.tokens ? [...options.tokens] : [];
  const agentsData = makeAgentsResponse();

  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      const parsed = new URL(urlStr, "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();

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

describe("SnippetsPage & SnippetDrawer (Screen 7)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders all client tabs from mocked snippets API", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    const manualToggle = await screen.findByTestId("toggle-manual-snippets-btn");
    expect(manualToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(manualToggle);
    await screen.findByRole("tab", { name: "Cursor" });
    expect(screen.getByRole("tab", { name: "Claude Code CLI" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Claude Desktop" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Codex TOML" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "OpenCode JSON" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "curl Verify" })).toBeInTheDocument();

    const codePre = screen.getByLabelText("Cursor config snippet");
    expect(codePre.textContent).toContain("http://127.0.0.1:8790/mcp");
    expect(codePre.textContent).toContain("<YOUR_ORS_TOKEN>");
  });

  it("changes rendered URL when selecting a gateway address preset or explicit route style", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    fireEvent.click(await screen.findByTestId("toggle-manual-snippets-btn"));
    await screen.findByRole("tab", { name: "Cursor" });

    const lanPresetBtn = screen
      .getAllByRole("button", { name: /192\.168\.1\.24:8790/i })[0];
    fireEvent.click(lanPresetBtn);

    await waitFor(() => {
      const codePre = screen.getByLabelText("Cursor config snippet");
      expect(codePre.textContent).toContain("http://192.168.1.24:8790/mcp");
    });

    fireEvent.click(screen.getByTestId("toggle-advanced-snippet-options"));
    const explicitBtn = screen.getByRole("button", {
      name: /^Explicit \(/i,
    });
    fireEvent.click(explicitBtn);

    await waitFor(() => {
      const codePre = screen.getByLabelText("Cursor config snippet");
      expect(codePre.textContent).toContain(
        "http://192.168.1.24:8790/p/macbook-pro/cursor/mcp"
      );
    });
  });

  it("substitutes token only in browser memory and never sends real token in snippets fetch calls", async () => {
    const fetchSpy = installSnippetsFetchMock();
    const copySpy = vi
      .spyOn(clipboardLib, "copyToClipboard")
      .mockResolvedValue({ ok: true, method: "clipboard" });

    renderWithQuery(<SnippetsPage />);
    fireEvent.click(await screen.findByTestId("toggle-manual-snippets-btn"));
    fireEvent.click(screen.getByTestId("toggle-advanced-snippet-options"));
    await screen.findByLabelText("Client bearer token");

    const secretToken = "ors_abc12345_supersecrettokenvalue";
    const tokenInput = screen.getByLabelText("Client bearer token");
    fireEvent.change(tokenInput, { target: { value: secretToken } });

    const codePre = screen.getByLabelText("Cursor config snippet");
    expect(codePre.textContent).toContain(secretToken);
    expect(codePre.textContent).not.toContain("<YOUR_ORS_TOKEN>");

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledTimes(1);
    });
    expect(copySpy.mock.calls[0][0]).toContain(secretToken);

    // Trigger another snippets fetch (preset change) and verify token is NEVER in any /snippets URL
    fireEvent.click(
      screen.getAllByRole("button", { name: /devbox\.local:8790/i })[0]
    );
    await waitFor(() => {
      expect(
        screen.getByLabelText("Cursor config snippet").textContent
      ).toContain("http://devbox.local:8790/mcp");
    });

    for (const call of fetchSpy.mock.calls) {
      const url = typeof call[0] === "string" ? call[0] : call[0].toString();
      if (url.includes("/snippets")) {
        expect(url).not.toContain(secretToken);
      }
    }
  });

  it("switches Claude Desktop template across remote HTTP, openresearchstudio connect, and uvx mcp-proxy", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    fireEvent.click(await screen.findByTestId("toggle-manual-snippets-btn"));
    const desktopTab = await screen.findByRole("tab", {
      name: "Claude Desktop",
    });
    fireEvent.click(desktopTab);

    expect(
      screen.getByLabelText("Claude Desktop (Remote HTTP) config snippet")
        .textContent
    ).toContain('"url": "http://127.0.0.1:8790/mcp"');

    fireEvent.click(
      screen.getByRole("button", { name: "ors connect (stdio)" })
    );
    const stdioPre = screen.getByLabelText(
      "Claude Desktop (Stdio via openresearchstudio connect) config snippet"
    );
    expect(stdioPre.textContent).toContain('"command": "openresearchstudio"');
    expect(stdioPre.textContent).toContain("ORS_TOKEN");

    fireEvent.click(
      screen.getByRole("button", { name: "uvx mcp-proxy (fallback)" })
    );
    const uvxPre = screen.getByLabelText(
      "Claude Desktop (Stdio Fallback via uvx mcp-proxy) config snippet"
    );
    expect(uvxPre.textContent).toContain('"command": "uvx"');
    expect(uvxPre.textContent).toContain("mcp-proxy");
  });

  it("runs live handshake verify on curl tab and supports reusable SnippetDrawer", async () => {
    installSnippetsFetchMock();
    const onOpenChange = vi.fn();

    renderWithQuery(
      <SnippetDrawer
        agentId="agent-1"
        open={true}
        onOpenChange={onOpenChange}
      />
    );

    fireEvent.click(await screen.findByTestId("toggle-manual-snippets-btn"));
    const curlTab = await screen.findByRole("tab", { name: "curl Verify" });
    fireEvent.click(curlTab);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Verify Handshake" })[1]
    );

    await screen.findByText("Handshake Passed");
    expect(screen.getByText("Discovered 8 tools")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Close snippets drawer" })
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("renders Claude Code CLI, Codex TOML, and OpenCode JSON tabs with expected content", async () => {
    installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    fireEvent.click(await screen.findByTestId("toggle-manual-snippets-btn"));
    const cliTab = await screen.findByRole("tab", { name: "Claude Code CLI" });
    fireEvent.click(cliTab);
    expect(
      screen.getByLabelText("Claude Code CLI config snippet").textContent
    ).toContain("claude mcp add --transport http openresearchstudio");

    fireEvent.click(screen.getByRole("tab", { name: "Codex TOML" }));
    const codexPre = screen.getByLabelText("Codex CLI config snippet");
    expect(codexPre.textContent).toContain("[mcp_servers.openresearchstudio]");
    expect(codexPre.textContent).toContain('bearer_token_env_var = "ORS_TOKEN"');

    fireEvent.click(screen.getByRole("tab", { name: "OpenCode JSON" }));
    const opencodePre = screen.getByLabelText("OpenCode config snippet");
    expect(opencodePre.textContent).toContain('"type": "remote"');
    expect(opencodePre.textContent).toContain('"enabled": true');
  });

  it("renders Step 2 self-setup prompt controls, remote address sync, preview toggle, and 1-paste token copy", async () => {
    const fetchSpy = installSnippetsFetchMock();
    const copySpy = vi
      .spyOn(clipboardLib, "copyToClipboard")
      .mockResolvedValue({ ok: true, method: "clipboard" });

    renderWithQuery(<SnippetsPage />);
    await screen.findByTestId("copy-self-setup-prompt");

    // Loopback warning appears when non-loopback candidate exists
    expect(
      screen.getByText(/Currently using Localhost/i)
    ).toBeInTheDocument();

    // Selecting LAN chip in Step 2 updates prompt URL
    const step2Group = screen.getByRole("group", {
      name: "Step 2 target address presets",
    });
    const lanChip = Array.from(step2Group.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("192.168.1.24:8790")
    );
    expect(lanChip).toBeDefined();
    fireEvent.click(lanChip!);

    // Preview toggles exact generated instructions (wait for refetch after URL switch)
    const previewBtn = await screen.findByRole("button", {
      name: "Preview instructions",
    });
    expect(
      screen.queryByText(/Currently using Localhost/i)
    ).not.toBeInTheDocument();
    fireEvent.click(previewBtn);
    const preview = await screen.findByTestId("self-setup-prompt-preview");
    expect(preview.textContent).toContain("http://192.168.1.24:8790/mcp");
    expect(preview.textContent).toContain("serverUrl");
    expect(preview.textContent).toContain("httpUrl");
    expect(preview.textContent).toContain("claude mcp add");
    expect(preview.textContent).toContain("config.toml");
    expect(preview.textContent).toContain("studio__read_artifact");
    expect(preview.textContent).toContain("studio__run_project_job");
    expect(preview.textContent).toContain("studio__compile_manuscript");

    // Default self-setup prompt stays token-free even after entering a token
    const secretToken = "ors_remote_secret_123456";
    fireEvent.click(screen.getByTestId("toggle-manual-snippets-btn"));
    fireEvent.click(screen.getByTestId("toggle-advanced-snippet-options"));
    fireEvent.change(screen.getByLabelText("Client bearer token"), {
      target: { value: secretToken },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Copy Agent Self-Setup Prompt" })
    );
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledTimes(1);
    });
    expect(copySpy.mock.calls[0][0]).not.toContain(secretToken);

    // 1-paste prompt includes token locally and never sends token to /snippets
    const onePasteBtn = screen.getByRole("button", {
      name: "Copy Prompt + Token (1-Paste)",
    });
    fireEvent.click(onePasteBtn);
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledTimes(2);
    });
    expect(copySpy.mock.calls[1][0]).toContain(secretToken);
    expect(copySpy.mock.calls[1][0]).toContain("http://192.168.1.24:8790/mcp");

    for (const call of fetchSpy.mock.calls) {
      const url = typeof call[0] === "string" ? call[0] : call[0].toString();
      if (url.includes("/snippets")) {
        expect(url).not.toContain(secretToken);
      }
    }
  });

  it("renders Configured Agent Connections with Tailscale hint and revokes a single token", async () => {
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
    fireEvent.click(
      within(panel).getByRole("button", {
        name: "Expand configured agent connections",
      })
    );
    expect(await screen.findByText("ors_test1234")).toBeInTheDocument();
    expect(panel.textContent).toContain("Tailscale");
    expect(panel.textContent).toContain("Remote IP on Local profile");
    expect(panel.textContent).toContain("13 calls");

    fireEvent.click(screen.getByRole("button", { name: "Revoke token laptop" }));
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

    expect(
      await screen.findByText("No active agent connections")
    ).toBeInTheDocument();
  });

  it("registers a new remote device with scaffold_default_roles=true and switches target agent", async () => {
    const fetchSpy = installSnippetsFetchMock();
    renderWithQuery(<SnippetsPage />);

    const regBtn = await screen.findByRole("button", {
      name: /Register Remote Device/i,
    });
    fireEvent.click(regBtn);

    fireEvent.change(screen.getByLabelText("Device Name"), {
      target: { value: "Lab MacBook" },
    });
    fireEvent.change(screen.getByLabelText("Allowed CIDRs (optional)"), {
      target: { value: "100.64.0.0/10" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Create Remote Device" })
    );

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

    expect(await screen.findByLabelText("Target client device")).toHaveValue(
      "machine-remote-1"
    );
  });
});
