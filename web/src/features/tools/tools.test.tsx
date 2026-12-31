import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import { ToastViewport } from "@/components/ui/toast";
import type { ApiSchemas } from "@/lib/api";
import ToolsPage from "./index";
import { formStateToArguments, buildInitialFormState, parseSchemaFields } from "./utils";

type ToolCatalogItemDTO = ApiSchemas["ToolCatalogItemDTO"];
type ToolCatalogListResponse = ApiSchemas["ToolCatalogListResponse"];
type ResourceCatalogListResponse = ApiSchemas["ResourceCatalogListResponse"];
type PromptCatalogListResponse = ApiSchemas["PromptCatalogListResponse"];
type AgentDTO = ApiSchemas["AgentDTO"];
type UpstreamServerDTO = ApiSchemas["UpstreamServerDTO"];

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
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
      <AskViewport />
      <ToastViewport />
    </QueryClientProvider>
  );
}

function makeServer(overrides: Partial<UpstreamServerDTO> = {}): UpstreamServerDTO {
  return {
    id: "srv-github",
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
      tool_count: 2,
      resource_count: 1,
      prompt_count: 1,
      aliased_tool_count: 1,
      restart_attempts: 0,
      session_dead: false,
      p95_latency_ms: 25,
      last_error: null,
      last_failure_at: null,
      last_success_at: "2026-12-16T00:00:00Z",
      last_transition_at: "2026-12-16T00:00:00Z",
    },
    ...overrides,
  };
}

function makeAgent(overrides: Partial<AgentDTO> = {}): AgentDTO {
  return {
    id: "agent-cursor",
    machine_id: "mach-1",
    machine_slug: "macbook-pro",
    machine_display_name: "MacBook Pro",
    slug: "cursor",
    display_name: "Cursor",
    client_type: "cursor",
    discovery_mode: "direct",
    pinned_tools: [],
    enabled: true,
    active_token_count: 1,
    effective_server_count: 1,
    effective_tool_count: 1,
    last_seen_at: "2026-12-16T00:00:00Z",
    created_at: "2026-12-16T00:00:00Z",
    updated_at: "2026-12-16T00:00:00Z",
    ...overrides,
  };
}

function makeTool(overrides: Partial<ToolCatalogItemDTO> = {}): ToolCatalogItemDTO {
  return {
    server_id: "srv-github",
    server_slug: "github",
    server_display_name: "GitHub MCP",
    server_enabled: true,
    original_name: "create_issue",
    exposed_name: "github__create_issue",
    full_namespaced_name: "github__create_issue",
    is_aliased: false,
    description: "Create a GitHub issue",
    input_schema: {
      type: "object",
      required: ["repo", "count"],
      properties: {
        repo: { type: "string", description: "owner/repo" },
        count: { type: "integer", description: "Issue count" },
        draft: { type: "boolean", description: "Draft mode" },
        priority: {
          type: "string",
          enum: ["low", "high"],
          description: "Priority",
        },
        labels: { type: "object", description: "Extra metadata" },
      },
    },
    output_schema: null,
    annotations: { readOnlyHint: false },
    estimated_tokens: 120,
    last_seen_at: "2026-12-16T00:00:00Z",
    preview: null,
    ...overrides,
  };
}

describe("Tools Catalog", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("groups tools by server, searches them, and shows files and prompts when there are any", async () => {
    const githubTool = makeTool();
    const longAliasedTool = makeTool({
      server_id: "srv-linear",
      server_slug: "linear",
      server_display_name: "Linear MCP",
      original_name:
        "very_long_linear_operation_name_that_exceeds_sixty_four_characters_total",
      exposed_name: "linear__very_long_linear_operation_na_1a2b3c",
      full_namespaced_name:
        "linear__very_long_linear_operation_name_that_exceeds_sixty_four_characters_total",
      is_aliased: true,
      description: "Delete linear workspace",
      annotations: { destructiveHint: true },
      estimated_tokens: 240,
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              makeServer(),
              makeServer({
                id: "srv-linear",
                slug: "linear",
                display_name: "Linear MCP",
              }),
            ],
            total: 2,
          })
        );
      }
      if (url.startsWith("/api/v1/agents")) {
        return Promise.resolve(jsonResponse({ items: [makeAgent()], total: 1 }));
      }
      if (url.startsWith("/api/v1/tools")) {
        const parsedUrl = new URL(url, "http://localhost");
        const serverId = parsedUrl.searchParams.get("server_id");
        const q = parsedUrl.searchParams.get("q")?.toLowerCase() ?? "";
        const all = [githubTool, longAliasedTool];
        const filtered = all.filter((t) => {
          if (serverId && t.server_id !== serverId) return false;
          if (q && !t.exposed_name.toLowerCase().includes(q)) return false;
          return true;
        });
        const body: ToolCatalogListResponse = {
          items: filtered,
          total: filtered.length,
          limit: 200,
          offset: 0,
          has_more: false,
          preview_summary: null,
        };
        return Promise.resolve(jsonResponse(body));
      }
      if (url.startsWith("/api/v1/resources")) {
        const body: ResourceCatalogListResponse = {
          items: [
            {
              server_id: "srv-github",
              server_slug: "github",
              server_display_name: "GitHub MCP",
              server_enabled: true,
              original_uri: "repo://readme",
              exposed_uri: "repo://github/readme",
              is_template: false,
              name: "README",
              title: "Repository README",
              description: "Main README",
              mime_type: "text/markdown",
              annotations: null,
              last_seen_at: "2026-12-16T00:00:00Z",
              preview: null,
            },
          ],
          total: 1,
          limit: 200,
          offset: 0,
          has_more: false,
          preview_summary: null,
        };
        return Promise.resolve(jsonResponse(body));
      }
      if (url.startsWith("/api/v1/prompts")) {
        const body: PromptCatalogListResponse = {
          items: [
            {
              server_id: "srv-github",
              server_slug: "github",
              server_display_name: "GitHub MCP",
              server_enabled: true,
              original_name: "review_pr",
              exposed_name: "github__review_pr",
              title: "Review PR",
              description: "Generate PR review",
              arguments: [{ name: "pr_number", required: true }],
              last_seen_at: "2026-12-16T00:00:00Z",
              preview: null,
            },
          ],
          total: 1,
          limit: 200,
          offset: 0,
          has_more: false,
          preview_summary: null,
        };
        return Promise.resolve(jsonResponse(body));
      }
      return Promise.resolve(jsonResponse({}));
    });

    renderWithQuery(<ToolsPage />);

    expect(await screen.findByText("create_issue")).toBeInTheDocument();
    expect(screen.getByText("GitHub MCP")).toBeInTheDocument();
    expect(screen.getByText("Linear MCP")).toBeInTheDocument();
    expect(screen.getAllByText("Can delete or overwrite")).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "linear" } });
    await waitFor(() => expect(screen.queryByText("create_issue")).not.toBeInTheDocument());

    // The name was too long for some agents: say what they see instead
    fireEvent.click(screen.getByRole("button", { name: /very_long_linear/ }));
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByText("linear__very_long_linear_operation_na_1a2b3c")).toBeInTheDocument();
    expect(drawer.getByText(longAliasedTool.full_namespaced_name)).toBeInTheDocument();
    fireEvent.click(drawer.getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(screen.getByRole("tab", { name: "Files and data" }));
    expect(await screen.findByText("repo://readme")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Ready-made prompts" }));
    fireEvent.click(await screen.findByRole("button", { name: /review_pr/ }));
    expect(screen.getByText("pr_number")).toBeInTheDocument();

    expect(fetchMock).toHaveBeenCalled();
  });

  it("says what one role may use, and nothing when that is not known", async () => {
    const visibleTool = makeTool({
      preview: {
        visible: true,
        machine_allowed: true,
        agent_allowed: true,
        locked_by_machine_ceiling: false,
        pinned: false,
        reason: "allowed",
      },
    });
    const hiddenTool = makeTool({
      original_name: "delete_repo",
      exposed_name: "github__delete_repo",
      full_namespaced_name: "github__delete_repo",
      annotations: { destructiveHint: true },
      preview: {
        visible: false,
        machine_allowed: true,
        agent_allowed: false,
        locked_by_machine_ceiling: false,
        pinned: false,
        reason: "denied",
      },
    });

    let returnNullSummary = false;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return Promise.resolve(jsonResponse({ items: [makeServer()], total: 1 }));
      }
      if (url.startsWith("/api/v1/agents")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              makeAgent(),
              makeAgent({
                id: "agent-codex",
                slug: "codex",
                display_name: "Codex",
              }),
            ],
            total: 2,
          })
        );
      }
      if (url.startsWith("/api/v1/rules")) {
        return Promise.resolve(
          jsonResponse({ items: [], policy_version: 13, total: 0 })
        );
      }
      if (url.startsWith("/api/v1/tools")) {
        const parsedUrl = new URL(url, "http://localhost");
        const agentId = parsedUrl.searchParams.get("preview_agent_id");
        if (!agentId) {
          return Promise.resolve(
            jsonResponse({
              items: [makeTool(), makeTool({ original_name: "delete_repo", exposed_name: "github__delete_repo", full_namespaced_name: "github__delete_repo" })],
              total: 2,
              limit: 200,
              offset: 0,
              has_more: false,
              preview_summary: null,
            })
          );
        }
        return Promise.resolve(
          jsonResponse({
            items: [visibleTool, hiddenTool],
            total: 2,
            limit: 200,
            offset: 0,
            has_more: false,
            preview_summary: returnNullSummary
              ? null
              : {
                  agent_id: agentId,
                  agent_display_name: "Cursor",
                  machine_id: "mach-1",
                  machine_display_name: "MacBook Pro",
                  discovery_mode: "direct",
                  visible_tools_count: 1,
                  total_tools_count: 2,
                  estimated_schema_tokens: 3214,
                  direct_mode_estimated_tokens: 3214,
                  lazy_bm25_recommended: false,
                  policy_version: 13,
                },
          })
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    renderWithQuery(<ToolsPage />);

    expect(await screen.findByText("create_issue")).toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "agent-cursor" } });
    expect(await screen.findByTestId("preview-summary-bar")).toHaveTextContent(
      "Cursor may use 1 of 2 tools. Their descriptions fill about 3.2k tokens of each chat."
    );
    expect(screen.getByRole("checkbox", { name: "Allow create_issue" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Allow delete_repo" })).not.toBeChecked();

    returnNullSummary = true;
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "agent-codex" } });
    await screen.findByRole("checkbox", { name: "Allow create_issue" });
    expect(screen.queryByTestId("preview-summary-bar")).not.toBeInTheDocument();
  });

  it("runs a tool from the form or from JSON, and explains an error", async () => {
    const tool = makeTool({
      annotations: { readOnlyHint: true },
    });

    const invokePayloads: unknown[] = [];
    let shouldFailInvoke = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse({ items: [makeServer()], total: 1 });
      }
      if (url.startsWith("/api/v1/agents")) {
        return jsonResponse({ items: [], total: 0 });
      }
      if (url.startsWith("/api/v1/tools/invoke")) {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        invokePayloads.push(body);
        if (shouldFailInvoke) {
          return jsonResponse(
            {
              error: {
                code: "SERVER_DISABLED",
                message: "Upstream server is disabled",
                details: { server_slug: "github" },
              },
            },
            409
          );
        }
        return jsonResponse({
          exposed_name: "github__create_issue",
          server_slug: "github",
          original_name: "create_issue",
          is_error: false,
          status: "ok",
          duration_ms: 142,
          content: [{ type: "text", text: '{"issue_number":42}' }],
          structured_content: { issue_number: 42 },
          error_code: null,
          error_message: null,
          audit_id: 1084,
        });
      }
      if (url.startsWith("/api/v1/tools")) {
        return jsonResponse({
          items: [tool],
          total: 1,
          limit: 200,
          offset: 0,
          has_more: false,
          preview_summary: null,
        });
      }
      return jsonResponse({});
    });

    renderWithQuery(<ToolsPage />);

    fireEvent.click(await screen.findByRole("button", { name: /create_issue/ }));

    // What is missing is said before anything runs
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Fill in repo.");
    expect(invokePayloads).toHaveLength(0);

    // Fill typed schema form fields
    fireEvent.change(screen.getByLabelText(/repo/), {
      target: { value: "acme/app" },
    });
    fireEvent.change(screen.getByLabelText(/count/), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByLabelText(/draft/));
    fireEvent.change(screen.getByLabelText(/priority/), {
      target: { value: "high" },
    });
    fireEvent.change(screen.getByLabelText(/labels/), {
      target: { value: '{"env":"prod"}' },
    });

    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    await waitFor(() => {
      expect(screen.getByText("It worked")).toBeInTheDocument();
    });
    expect(screen.getByText("142 ms, log entry 1084")).toBeInTheDocument();
    // Sent as text and as data, shown once
    expect(screen.getAllByText(/"issue_number": 42/)).toHaveLength(1);
    expect(invokePayloads[0]).toEqual({
      exposed_name: "github__create_issue",
      arguments: {
        repo: "acme/app",
        count: 3,
        draft: true,
        priority: "high",
        labels: { env: "prod" },
      },
      simulate_agent_id: null,
    });

    // Switch to Raw JSON mode and trigger an error envelope
    fireEvent.click(screen.getByRole("button", { name: "Write the input as JSON" }));
    const rawTextarea = screen.getByLabelText("Input as JSON");
    fireEvent.change(rawTextarea, {
      target: { value: '{"repo":"acme/raw","count":1}' },
    });

    shouldFailInvoke = true;
    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not run it. Upstream server is disabled"
      );
    });
    expect(screen.getByText(/SERVER_DISABLED \(HTTP 409\)/)).toBeInTheDocument();
    expect(invokePayloads[1]).toEqual({
      exposed_name: "github__create_issue",
      arguments: { repo: "acme/raw", count: 1 },
      simulate_agent_id: null,
    });
  });

  it("changes what a role may use, and takes it back when saving fails", async () => {
    const tool = makeTool({
      preview: {
        visible: true,
        machine_allowed: true,
        agent_allowed: true,
        locked_by_machine_ceiling: false,
        pinned: false,
        reason: "allowed",
      },
    });

    const putBodies: unknown[] = [];
    let failPut = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/servers")) {
        return jsonResponse({ items: [makeServer()], total: 1 });
      }
      if (url.startsWith("/api/v1/agents")) {
        return jsonResponse({ items: [makeAgent()], total: 1 });
      }
      if (url.startsWith("/api/v1/rules/agent/agent-cursor") && init?.method === "PUT") {
        putBodies.push(JSON.parse(String(init.body)));
        if (failPut) {
          return jsonResponse(
            {
              error: {
                code: "POLICY_VERSION_CONFLICT",
                message: "Policy version conflict",
              },
            },
            409
          );
        }
        return jsonResponse({
          scope_type: "agent",
          scope_id: "agent-cursor",
          server_id: "srv-github",
          policy_version: 14,
          rules: [],
          broadcast: {
            generation: 2,
            subscriptions_listen_notified: true,
            handshake_sessions_notified: 1,
            handshake_sessions_failed: 0,
          },
        });
      }
      if (url.startsWith("/api/v1/rules")) {
        return jsonResponse({
          items: [
            {
              id: "rule-1",
              scope_type: "agent",
              scope_id: "agent-cursor",
              server_id: "srv-github",
              capability_type: "tool",
              target_pattern: "other_tool",
              effect: "allow",
              created_at: "2026-12-16T00:00:00Z",
            },
          ],
          policy_version: 13,
          total: 1,
        });
      }
      if (url.startsWith("/api/v1/tools")) {
        return jsonResponse({
          items: [tool],
          total: 1,
          limit: 200,
          offset: 0,
          has_more: false,
          preview_summary: {
            agent_id: "agent-cursor",
            agent_display_name: "Cursor",
            machine_id: "mach-1",
            machine_display_name: "MacBook Pro",
            discovery_mode: "direct",
            visible_tools_count: 1,
            total_tools_count: 1,
            estimated_schema_tokens: 120,
            direct_mode_estimated_tokens: 120,
            lazy_bm25_recommended: false,
            policy_version: 13,
          },
        });
      }
      return jsonResponse({});
    });

    renderWithQuery(<ToolsPage />);

    await screen.findByText("create_issue");
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "agent-cursor" } });
    const box = () => screen.getByRole("checkbox", { name: "Allow create_issue" });
    await waitFor(() => expect(box()).toBeEnabled());

    fireEvent.click(box());
    await waitFor(() => {
      expect(putBodies).toHaveLength(1);
    });
    expect(putBodies[0]).toEqual({
      server_id: "srv-github",
      expected_policy_version: 13,
      rules: [
        {
          server_id: "srv-github",
          capability_type: "tool",
          target_pattern: "other_tool",
          effect: "allow",
        },
        {
          server_id: "srv-github",
          capability_type: "tool",
          target_pattern: "create_issue",
          effect: "deny",
        },
      ],
    });
    expect(await screen.findByText("Cursor may no longer use create_issue")).toBeInTheDocument();

    failPut = true;
    await waitFor(() => expect(box()).toBeEnabled());
    fireEvent.click(box());
    expect(
      await screen.findByText("Could not save the change. Policy version conflict")
    ).toBeInTheDocument();
    expect(box()).toBeChecked();
  });

  it("asks before it runs a tool that can delete things", async () => {
    const invoked = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/v1/tools/invoke")) {
        invoked();
        return jsonResponse({ status: "ok", is_error: false, duration_ms: 1, audit_id: 1 });
      }
      if (url.startsWith("/api/v1/tools")) {
        return jsonResponse({
          items: [
            makeTool({
              original_name: "delete_repo",
              input_schema: {},
              annotations: { destructiveHint: true },
            }),
          ],
          total: 1,
        });
      }
      return jsonResponse({ items: [], total: 0 });
    });
    renderWithQuery(<ToolsPage />);

    fireEvent.click(await screen.findByRole("button", { name: /delete_repo/ }));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const question = await screen.findByText("Run delete_repo?");
    expect(invoked).not.toHaveBeenCalled();
    fireEvent.click(
      within(question.closest<HTMLElement>("[role=alertdialog],[role=dialog]")!).getByRole(
        "button",
        { name: "Run it" }
      )
    );
    expect(await screen.findByText("It worked")).toBeInTheDocument();
    expect(invoked).toHaveBeenCalledTimes(1);
  });

  it("says so when a setting that is on by default is switched off", () => {
    const fields = parseSchemaFields({
      properties: { recursive: { type: "boolean", default: true }, dry: { type: "boolean" } },
    });
    const form = buildInitialFormState(fields);
    expect(formStateToArguments(fields, form)).toEqual({ ok: true, args: { recursive: true } });
    expect(formStateToArguments(fields, { ...form, recursive: false })).toEqual({
      ok: true,
      args: { recursive: false },
    });
  });
});
