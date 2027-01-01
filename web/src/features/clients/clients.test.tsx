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
import { AskViewport } from "@/components/ui/ask";
import ClientsPage from "./index";
import { deriveServerMode, parseCidrInput } from "./utils";
import type { ApiSchemas } from "@/lib/api";

type MachineDTO = ApiSchemas["MachineDTO"];
type AgentDTO = ApiSchemas["AgentDTO"];
type ClientTokenDTO = ApiSchemas["ClientTokenDTO"];
type PermissionMatrixResponseDTO = ApiSchemas["PermissionMatrixResponseDTO"];
type MatrixServerEntryDTO = ApiSchemas["MatrixServerEntryDTO"];

function makeMachine(overrides: Partial<MachineDTO> = {}): MachineDTO {
  return {
    id: "m-1",
    slug: "macbook-pro",
    display_name: "MacBook Pro",
    os_hint: "macos",
    enabled: true,
    allowed_cidrs: ["192.168.1.0/24"],
    agent_count: 1,
    allowed_server_count: 2,
    clearance_tier: "cloud",
    last_seen_at: "2026-12-16T22:50:00Z",
    created_at: "2026-12-16T00:00:00Z",
    updated_at: "2026-12-16T00:00:00Z",
    ...overrides,
  };
}

function makeAgent(overrides: Partial<AgentDTO> = {}): AgentDTO {
  return {
    id: "a-1",
    machine_id: "m-1",
    machine_slug: "macbook-pro",
    machine_display_name: "MacBook Pro",
    slug: "cursor",
    display_name: "Cursor IDE",
    client_type: "cursor",
    discovery_mode: "direct",
    enabled: true,
    pinned_tools: ["github__get_issue"],
    active_token_count: 1,
    effective_server_count: 2,
    effective_tool_count: 3,
    last_seen_at: "2026-12-16T22:55:00Z",
    created_at: "2026-12-16T00:00:00Z",
    updated_at: "2026-12-16T00:00:00Z",
    ...overrides,
  };
}

function makeToken(overrides: Partial<ClientTokenDTO> = {}): ClientTokenDTO {
  return {
    id: "tok-1",
    agent_id: "a-1",
    label: "cursor-laptop",
    token_prefix: "ors_9f2a1c...",
    status: "active",
    last_used_at: "2026-12-16T22:55:00Z",
    last_ip: "192.168.1.42",
    expires_at: null,
    revoked_at: null,
    created_at: "2026-12-16T00:00:00Z",
    ...overrides,
  };
}

function makeMatrix(): PermissionMatrixResponseDTO {
  const githubServer: MatrixServerEntryDTO = {
    server_id: "srv-gh",
    server_slug: "github",
    server_display_name: "GitHub MCP",
    server_enabled: true,
    health_state: "healthy",
    mode: "custom",
    machine_ceiling_blocked: false,
    allowed_tool_count: 1,
    total_tool_count: 2,
    allowed_resource_count: 0,
    total_resource_count: 0,
    allowed_prompt_count: 0,
    total_prompt_count: 0,
    tools: [
      {
        original_name: "get_issue",
        exposed_name: "github__get_issue",
        is_aliased: false,
        is_template: false,
        description: "Read a GitHub issue",
        destructive_hint: false,
        read_only_hint: true,
        scope_effect: "allow",
        machine_allowed: true,
        agent_allowed: true,
        effective_allowed: true,
        locked_by_machine_ceiling: false,
        reason: "allowed",
      },
      {
        original_name: "delete_branch",
        exposed_name: "github__delete_branch",
        is_aliased: false,
        is_template: false,
        description: "Delete a branch",
        destructive_hint: true,
        read_only_hint: false,
        scope_effect: "none",
        machine_allowed: true,
        agent_allowed: false,
        effective_allowed: false,
        locked_by_machine_ceiling: false,
        reason: "denied_by_agent",
      },
    ],
    resources: [],
    prompts: [],
  };

  const fsServer: MatrixServerEntryDTO = {
    server_id: "srv-fs",
    server_slug: "filesystem",
    server_display_name: "Filesystem",
    server_enabled: true,
    health_state: "healthy",
    mode: "all_tools",
    machine_ceiling_blocked: false,
    allowed_tool_count: 1,
    total_tool_count: 1,
    allowed_resource_count: 0,
    total_resource_count: 0,
    allowed_prompt_count: 0,
    total_prompt_count: 0,
    tools: [
      {
        original_name: "read_file",
        exposed_name: "filesystem__read_file",
        is_aliased: false,
        is_template: false,
        description: "Read file contents",
        destructive_hint: false,
        read_only_hint: true,
        scope_effect: "inherit_wildcard",
        machine_allowed: true,
        agent_allowed: true,
        effective_allowed: true,
        locked_by_machine_ceiling: false,
        reason: "allowed",
      },
    ],
    resources: [],
    prompts: [],
  };

  const lockedServer: MatrixServerEntryDTO = {
    server_id: "srv-shell",
    server_slug: "shell",
    server_display_name: "Shell Runner",
    server_enabled: true,
    health_state: "healthy",
    mode: "denied",
    machine_ceiling_blocked: true,
    allowed_tool_count: 0,
    total_tool_count: 1,
    allowed_resource_count: 0,
    total_resource_count: 0,
    allowed_prompt_count: 0,
    total_prompt_count: 0,
    tools: [
      {
        original_name: "exec_cmd",
        exposed_name: "shell__exec_cmd",
        is_aliased: false,
        is_template: false,
        description: "Run shell command",
        destructive_hint: true,
        read_only_hint: false,
        scope_effect: "none",
        machine_allowed: false,
        agent_allowed: false,
        effective_allowed: false,
        locked_by_machine_ceiling: true,
        reason: "locked_by_machine_ceiling",
      },
    ],
    resources: [],
    prompts: [],
  };

  return {
    scope_type: "agent",
    scope_id: "a-1",
    machine_id: "m-1",
    policy_version: 7,
    servers: [githubServer, fsServer, lockedServer],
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
    <QueryClientProvider client={client}>
      {ui}
      <AskViewport />
    </QueryClientProvider>
  );
}

describe("ClientsPage (Screen 6)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("derives 3-state server modes (Denied / All Tools / Custom N/M) and validates CIDRs", () => {
    const matrix = makeMatrix();
    expect(deriveServerMode(matrix.servers[0])).toMatchObject({
      mode: "custom",
      allowedTools: 1,
      totalTools: 2,
    });
    expect(deriveServerMode(matrix.servers[1])).toMatchObject({
      mode: "all_tools",
      allowedTools: 1,
      totalTools: 1,
    });
    expect(deriveServerMode(matrix.servers[2])).toMatchObject({
      mode: "denied",
      allowedTools: 0,
      totalTools: 1,
    });

    expect(parseCidrInput("192.168.1.0/24, 10.0.0.1/32")).toEqual({
      cidrs: ["192.168.1.0/24", "10.0.0.1/32"],
      invalid: [],
    });
    expect(parseCidrInput("999.0.0.1/24, bad-cidr")).toEqual({
      cidrs: [],
      invalid: ["999.0.0.1/24", "bad-cidr"],
    });
  });

  it("renders matrix 3-state switches and ceiling locks when machine-denied", async () => {
    const matrix = makeMatrix();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/machines")) {
        return jsonResponse({ items: [makeMachine()], total: 1 });
      }
      if (url.startsWith("/api/v1/agents")) {
        return jsonResponse({ items: [makeAgent()], total: 1 });
      }
      if (url.startsWith("/api/v1/rules/matrix")) {
        return jsonResponse(matrix);
      }
      return jsonResponse({});
    });

    renderWithQuery(<ClientsPage />);

    const ghRow = await screen.findByTestId("matrix-server-github");
    expect(within(ghRow).getByRole("button", { name: "Custom 1/2" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const fsRow = screen.getByTestId("matrix-server-filesystem");
    expect(within(fsRow).getByRole("button", { name: "All Tools" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const shellRow = screen.getByTestId("matrix-server-shell");
    expect(within(shellRow).getByText("Machine Ceiling")).toBeInTheDocument();
    expect(within(shellRow).getByRole("button", { name: "Denied" })).toBeDisabled();
    expect(within(shellRow).getByRole("button", { name: "All Tools" })).toBeDisabled();

    // Expand shell server to verify locked tool checkbox & destructive badge
    fireEvent.click(within(shellRow).getByRole("button", { expanded: false }));
    const execCheckbox = await within(shellRow).findByRole("checkbox", {
      name: "Allow tool exec_cmd",
    });
    expect(execCheckbox).toBeDisabled();
    expect(within(shellRow).getByText("Destructive")).toBeInTheDocument();
    expect(
      within(shellRow).getByLabelText("Locked by machine ceiling for exec_cmd")
    ).toBeInTheDocument();
  });

  it("toggles machine kill switch via PATCH and validates CIDR pin client-side", async () => {
    const machine = makeMachine();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";
        if (url === "/api/v1/machines" && method === "GET") {
          return jsonResponse({ items: [machine], total: 1 });
        }
        if (url === "/api/v1/machines/m-1" && method === "PATCH") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return jsonResponse({ ...machine, ...body });
        }
        if (url === "/api/v1/agents") {
          return jsonResponse({ items: [makeAgent()], total: 1 });
        }
        if (url.startsWith("/api/v1/rules/matrix")) {
          return jsonResponse(makeMatrix());
        }
        return jsonResponse({});
      });

    renderWithQuery(<ClientsPage />);

    const killSwitch = await screen.findByRole("switch", {
      name: "Machine kill switch for MacBook Pro",
    });
    expect(killSwitch).toHaveAttribute("aria-checked", "true");

    fireEvent.click(killSwitch);
    const confirmBlockBtn = await screen.findByRole("button", { name: "Block device" });
    fireEvent.click(confirmBlockBtn);

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/machines/m-1" && init?.method === "PATCH"
      );
      expect(patchCall).toBeTruthy();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        enabled: false,
      });
    });

    // Open collapsed IP Allowlist editor, then verify client-side CIDR validation
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const cidrInput = screen.getByLabelText("Allowed CIDRs");
    fireEvent.change(cidrInput, { target: { value: "not-a-cidr" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CIDR" }));

    expect(
      await screen.findByText(/Invalid CIDR notation: not-a-cidr/i)
    ).toBeInTheDocument();
  });

  it("shows plaintext token once in create modal and never in token list, and rotates with overlap_minutes", async () => {
    const existingToken = makeToken();
    const createdPlaintext = "ors_live_one_time_secret_abc123";
    const rotatedPlaintext = "ors_live_rotated_secret_xyz789";

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";

        if (url === "/api/v1/machines") {
          return jsonResponse({ items: [makeMachine()], total: 1 });
        }
        if (url === "/api/v1/agents") {
          return jsonResponse({ items: [makeAgent()], total: 1 });
        }
        if (url.startsWith("/api/v1/rules/matrix")) {
          return jsonResponse(makeMatrix());
        }
        if (url === "/api/v1/agents/a-1/tokens" && method === "GET") {
          return jsonResponse({ items: [existingToken], total: 1 });
        }
        if (url === "/api/v1/agents/a-1/tokens" && method === "POST") {
          return jsonResponse({
            token: createdPlaintext,
            token_record: makeToken({
              id: "tok-2",
              label: "ci-runner",
              token_prefix: "ors_live_one...",
            }),
            warning:
              "Copy this token now. It is stored as a SHA-256 hash and will never be shown again.",
          });
        }
        if (url === "/api/v1/tokens/tok-1/rotate" && method === "POST") {
          return jsonResponse({
            token: rotatedPlaintext,
            overlap_minutes: 15,
            previous_token_valid_until: "2026-12-16T23:15:00Z",
            previous_token: existingToken,
            new_token_record: makeToken({
              id: "tok-3",
              label: "cursor-laptop",
              token_prefix: "ors_live_rot...",
            }),
            warning:
              "Copy this new token now. It is stored as a SHA-256 hash and will never be shown again.",
          });
        }
        return jsonResponse({});
      });

    renderWithQuery(<ClientsPage />);

    const tokensTab = await screen.findByRole("tab", { name: /Tokens/i });
    fireEvent.click(tokensTab);

    // Token list shows prefix/label/status only — never plaintext
    expect(await screen.findByText("ors_9f2a1c...")).toBeInTheDocument();
    expect(screen.queryByText(createdPlaintext)).not.toBeInTheDocument();

    // Create token -> one-time modal shows plaintext once
    fireEvent.change(screen.getByLabelText("Token Label"), {
      target: { value: "ci-runner" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Token" }));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("This token is only shown once.")
    ).toBeInTheDocument();
    expect(
      within(dialog).getByLabelText("Plaintext bearer token")
    ).toHaveValue(createdPlaintext);

    // Close modal -> plaintext is gone from DOM
    fireEvent.click(
      within(dialog).getByRole("button", { name: /Done — I saved this token/i })
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(createdPlaintext)).not.toBeInTheDocument();

    // Rotate with overlap_minutes=15
    fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
    fireEvent.change(screen.getByLabelText("Overlap minutes"), {
      target: { value: "15" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Rotate" }));

    await waitFor(() => {
      const rotateCall = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/tokens/tok-1/rotate" && init?.method === "POST"
      );
      expect(rotateCall).toBeTruthy();
      expect(JSON.parse(String(rotateCall?.[1]?.body))).toEqual({
        overlap_minutes: 15,
      });
    });

    const rotateDialog = await screen.findByRole("dialog");
    expect(
      within(rotateDialog).getByLabelText("Plaintext bearer token")
    ).toHaveValue(rotatedPlaintext);
  });

  it("rolls back optimistic matrix save and refreshes on 409 policy conflict", async () => {
    const matrix = makeMatrix();
    let matrixCalls = 0;

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";

        if (url === "/api/v1/machines") {
          return jsonResponse({ items: [makeMachine()], total: 1 });
        }
        if (url === "/api/v1/agents") {
          return jsonResponse({ items: [makeAgent()], total: 1 });
        }
        if (url.startsWith("/api/v1/rules/matrix")) {
          matrixCalls += 1;
          return jsonResponse({
            ...matrix,
            policy_version: matrixCalls > 1 ? 8 : 7,
          });
        }
        if (url === "/api/v1/rules/agent/a-1" && method === "PUT") {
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
        return jsonResponse({});
      });

    renderWithQuery(<ClientsPage />);

    const ghRow = await screen.findByTestId("matrix-server-github");
    const allToolsBtn = within(ghRow).getByRole("button", { name: "All Tools" });
    fireEvent.click(allToolsBtn);

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/rules/agent/a-1" && init?.method === "PUT"
      );
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({
        expected_policy_version: 7,
        server_id: "srv-gh",
      });
    });

    // After 409, matrix rolls back to Custom 1/2 and refetches policy v8
    expect(await screen.findByText("policy v8")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("matrix-server-github")).getByRole("button", {
        name: "Custom 1/2",
      })
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("expands a server row, toggles individual tool checkboxes, and switches 3-state mode with optimistic PUT", async () => {
    let currentMatrix = makeMatrix();
    const putPayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/v1/machines") {
        return jsonResponse({ items: [makeMachine()], total: 1 });
      }
      if (url === "/api/v1/agents") {
        return jsonResponse({ items: [makeAgent()], total: 1 });
      }
      if (url.startsWith("/api/v1/rules/matrix")) {
        return jsonResponse(currentMatrix);
      }
      if (url === "/api/v1/rules/agent/a-1" && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as {
          server_id: string;
          rules: Array<{ target_pattern: string; effect: string }>;
        };
        putPayloads.push(body);
        const allowedPatterns = new Set(
          body.rules.filter((r) => r.effect === "allow").map((r) => r.target_pattern)
        );
        const allowAll = allowedPatterns.has("*");
        currentMatrix = {
          ...currentMatrix,
          policy_version: 7 + putPayloads.length,
          servers: currentMatrix.servers.map((srv) => {
            if (srv.server_id !== body.server_id) return srv;
            const updatedTools = srv.tools.map((t) => {
              const allowed = allowAll || allowedPatterns.has(t.original_name ?? "");
              return {
                ...t,
                agent_allowed: allowed,
                effective_allowed: allowed,
                scope_effect: allowed ? ("allow" as const) : ("none" as const),
              };
            });
            const allowedCount = updatedTools.filter((t) => t.effective_allowed).length;
            return {
              ...srv,
              mode:
                allowedCount === 0
                  ? "denied"
                  : allowedCount === updatedTools.length
                    ? "all_tools"
                    : "custom",
              allowed_tool_count: allowedCount,
              tools: updatedTools,
            };
          }),
        };
        return jsonResponse({
          scope_type: "agent",
          scope_id: "a-1",
          server_id: body.server_id,
          policy_version: 7 + putPayloads.length,
          rules_count: Array.isArray(body.rules) ? body.rules.length : 0,
        });
      }
      return jsonResponse({});
    });

    renderWithQuery(<ClientsPage />);

    const ghRow = await screen.findByTestId("matrix-server-github");
    fireEvent.click(within(ghRow).getByRole("button", { expanded: false }));

    const deleteCheckbox = await within(ghRow).findByRole("checkbox", {
      name: "Allow tool delete_branch",
    });
    expect(deleteCheckbox).not.toBeChecked();

    fireEvent.click(deleteCheckbox);

    await waitFor(() => {
      expect(putPayloads).toHaveLength(1);
    });

    expect(putPayloads[0]).toMatchObject({
      expected_policy_version: 7,
      server_id: "srv-gh",
    });
    expect(putPayloads[0].rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          capability_type: "tool",
          target_pattern: "get_issue",
          effect: "allow",
        }),
        expect.objectContaining({
          capability_type: "tool",
          target_pattern: "delete_branch",
          effect: "allow",
        }),
      ])
    );
    expect(
      within(ghRow).getByRole("button", { name: "All Tools" })
    ).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("policy v8")).toBeInTheDocument();

    // Now switch server mode to Denied
    fireEvent.click(within(ghRow).getByRole("button", { name: "Denied" }));

    await waitFor(() => {
      expect(putPayloads).toHaveLength(2);
    });
    expect(putPayloads[1]).toEqual({
      expected_policy_version: 8,
      server_id: "srv-gh",
      rules: [],
    });
    expect(
      within(ghRow).getByRole("button", { name: "Denied" })
    ).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("policy v9")).toBeInTheDocument();
  });

  it("renders Configured Agent Connections, jumps to device/role Tokens tab on click, and sends scaffold_default_roles when creating a device", async () => {
    const localMachine = makeMachine({
      id: "m-local",
      slug: "local",
      display_name: "Local Workstation",
      agent_count: 1,
    });
    const localAgent = makeAgent({
      id: "a-local-lead",
      machine_id: "m-local",
      machine_slug: "local",
      machine_display_name: "Local Workstation",
      slug: "lead-researcher",
      display_name: "Lead Researcher",
    });

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";

        if (url === "/api/v1/machines" && method === "GET") {
          return jsonResponse({
            items: [localMachine, makeMachine({ id: "m-2", slug: "lab-pc", display_name: "Lab PC" })],
            total: 2,
          });
        }
        if (url === "/api/v1/machines" && method === "POST") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return jsonResponse(
            makeMachine({
              id: "m-new",
              slug: String(body.slug),
              display_name: String(body.display_name),
              agents: [
                makeAgent({
                  id: "a-new-lead",
                  machine_id: "m-new",
                  machine_slug: String(body.slug),
                  machine_display_name: String(body.display_name),
                  slug: "lead-researcher",
                  display_name: "Lead Researcher",
                }),
              ],
            }),
            201
          );
        }
        if (url === "/api/v1/agents") {
          return jsonResponse({
            items: [
              localAgent,
              makeAgent({
                id: "a-2",
                machine_id: "m-2",
                machine_slug: "lab-pc",
                machine_display_name: "Lab PC",
                slug: "lead-researcher",
                display_name: "Lead Researcher",
              }),
            ],
            total: 2,
          });
        }
        if (url.startsWith("/api/v1/tokens")) {
          return jsonResponse({
            items: [
              {
                ...makeToken({
                  id: "tok-lab",
                  agent_id: "a-2",
                  label: "lab-cli",
                  token_prefix: "ors_lab12345",
                  last_ip: "100.64.0.42",
                }),
                agent_slug: "lead-researcher",
                agent_display_name: "Lead Researcher",
                agent_enabled: true,
                machine_id: "m-2",
                machine_slug: "lab-pc",
                machine_display_name: "Lab PC",
                machine_enabled: true,
                call_count: 7,
                is_remote_device: true,
              },
            ],
            total: 1,
            active_count: 1,
            revoked_count: 0,
            expired_count: 0,
          });
        }
        if (url === "/api/v1/agents/a-2/tokens") {
          return jsonResponse({
            items: [
              makeToken({
                id: "tok-lab",
                agent_id: "a-2",
                label: "lab-cli",
                token_prefix: "ors_lab12345",
              }),
            ],
            total: 1,
          });
        }
        if (url.startsWith("/api/v1/rules/matrix")) {
          return jsonResponse(makeMatrix());
        }
        return jsonResponse({});
      });

    renderWithQuery(<ClientsPage />);

    const panel = await screen.findByTestId("connected-agents-panel");
    fireEvent.click(
      within(panel).getByRole("button", {
        name: "Expand configured agent connections",
      })
    );
    const jumpBtn = await within(panel).findByRole("button", {
      name: "Lab PC / Lead Researcher",
    });
    fireEvent.click(jumpBtn);

    // Switches to Lab PC and opens the Tokens tab
    await waitFor(() => {
      const tokensTab = screen.getByRole("tab", { name: /Tokens/i });
      expect(tokensTab).toHaveAttribute("aria-selected", "true");
    });

    // Adding a device in MachinesSidebar sends scaffold_default_roles: true by default
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(screen.getByLabelText("Display Name"), {
      target: { value: "Field Laptop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Device" }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/machines" && init?.method === "POST"
      );
      expect(postCall).toBeTruthy();
      expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
        display_name: "Field Laptop",
        slug: "field-laptop",
        scaffold_default_roles: true,
      });
    });
  });

  it("promotes a Remote IP on Local profile token to a dedicated Remote Device", async () => {
    let promotePayload: Record<string, unknown> | null = null;
    const localMachine = makeMachine();
    const localAgent = makeAgent();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/machines" && method === "GET") {
        return jsonResponse({ items: [localMachine], total: 1 });
      }
      if (url === "/api/v1/agents" && method === "GET") {
        return jsonResponse({ items: [localAgent], total: 1 });
      }
      if (url.startsWith("/api/v1/tokens?include_revoked") && method === "GET") {
        return jsonResponse({
          items: [
            {
              ...makeToken({
                id: "tok-rem",
                agent_id: localAgent.id,
                label: "Remote Laptop",
                token_prefix: "ors_rem12345",
                last_ip: "100.64.0.99",
              }),
              agent_slug: "lead-researcher",
              agent_display_name: "Lead Researcher",
              agent_enabled: true,
              machine_id: localMachine.id,
              machine_slug: "local",
              machine_display_name: "Local Workstation",
              machine_enabled: true,
              call_count: 4,
              is_remote_device: false,
            },
          ],
          total: 1,
          active_count: 1,
          revoked_count: 0,
          expired_count: 0,
        });
      }
      if (url === "/api/v1/tokens/tok-rem/reassign-machine" && method === "POST") {
        promotePayload = JSON.parse(String(init?.body ?? "{}"));
        const newMachine = makeMachine({ id: "m-rem", slug: "remote-laptop", display_name: "Remote Laptop" });
        const newAgent = makeAgent({ id: "a-rem", machine_id: "m-rem", machine_slug: "remote-laptop", machine_display_name: "Remote Laptop" });
        return jsonResponse({
          token_record: {
            ...makeToken({ id: "tok-rem", agent_id: "a-rem", label: "Remote Laptop", token_prefix: "ors_rem12345", last_ip: "100.64.0.99" }),
            agent_slug: "lead-researcher",
            agent_display_name: "Lead Researcher",
            agent_enabled: true,
            machine_id: "m-rem",
            machine_slug: "remote-laptop",
            machine_display_name: "Remote Laptop",
            machine_enabled: true,
            call_count: 4,
            is_remote_device: true,
          },
          machine: newMachine,
          agent: newAgent,
          rotated: false,
          new_token: null,
          note: "Reassigned seamlessly",
        });
      }
      if (url.startsWith("/api/v1/rules/matrix")) return jsonResponse(makeMatrix());
      return jsonResponse({});
    });

    renderWithQuery(<ClientsPage />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Expand configured agent connections",
      })
    );
    const promoteBtn = await screen.findByTestId("promote-token-tok-rem");
    fireEvent.click(promoteBtn);

    const dialog = await screen.findByRole("dialog", { name: "Promote to Remote Device" });
    expect(within(dialog).getByLabelText(/Allowed CIDRs/i)).toHaveValue("100.64.0.99/32");
    fireEvent.click(within(dialog).getByRole("button", { name: "Promote Device" }));

    await waitFor(() => {
      expect(promotePayload).toEqual({
        mode: "create",
        machine_slug: "remote-laptop",
        machine_display_name: "Remote Laptop",
        os_hint: "linux",
        allowed_cidrs: ["100.64.0.99/32"],
        rotate_token: false,
      });
    });
  });

  it("allows moving a local token onto an existing remote device in the Promote modal", async () => {
    let promotePayload: Record<string, unknown> | null = null;
    const localMachine = makeMachine({ id: "m-local", slug: "local", display_name: "Local Workstation" });
    const existingRemote = makeMachine({ id: "m-mac", slug: "macbook", display_name: "MacBook Pro" });
    const localAgent = makeAgent({ id: "a-local", machine_id: localMachine.id, machine_slug: "local", machine_display_name: "Local Workstation" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/machines") return jsonResponse({ items: [localMachine, existingRemote], total: 2 });
      if (url === "/api/v1/agents") return jsonResponse({ items: [localAgent], total: 1 });
      if (url.startsWith("/api/v1/tokens?include_revoked")) {
        return jsonResponse({
          items: [
            {
              ...makeToken({ id: "tok-ex", agent_id: localAgent.id, label: "Second Agent", token_prefix: "ors_ex123456", last_ip: "100.64.0.99" }),
              agent_slug: "lead-researcher",
              agent_display_name: "Lead Researcher",
              agent_enabled: true,
              machine_id: localMachine.id,
              machine_slug: "local",
              machine_display_name: "Local Workstation",
              machine_enabled: true,
              call_count: 1,
              is_remote_device: false,
            },
          ],
          total: 1,
          active_count: 1,
          revoked_count: 0,
          expired_count: 0,
        });
      }
      if (url === "/api/v1/tokens/tok-ex/reassign-machine" && method === "POST") {
        promotePayload = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          token_record: {
            ...makeToken({ id: "tok-ex", agent_id: "a-mac", label: "Second Agent", token_prefix: "ors_ex123456", last_ip: "100.64.0.99" }),
            agent_slug: "lead-researcher",
            agent_display_name: "Lead Researcher",
            agent_enabled: true,
            machine_id: "m-mac",
            machine_slug: "macbook",
            machine_display_name: "MacBook Pro",
            machine_enabled: true,
            call_count: 1,
            is_remote_device: true,
          },
          machine: existingRemote,
          agent: makeAgent({ id: "a-mac", machine_id: "m-mac", machine_slug: "macbook", machine_display_name: "MacBook Pro" }),
          rotated: false,
          new_token: null,
          note: "Moved",
        });
      }
      if (url.startsWith("/api/v1/rules/matrix")) return jsonResponse(makeMatrix());
      return jsonResponse({});
    });

    renderWithQuery(<ClientsPage />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Expand configured agent connections",
      })
    );
    fireEvent.click(await screen.findByTestId("promote-token-tok-ex"));
    const dialog = await screen.findByRole("dialog", { name: "Promote to Remote Device" });
    fireEvent.click(await within(dialog).findByRole("tab", { name: "Move to existing device" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Promote Device" }));

    await waitFor(() => {
      expect(promotePayload).toEqual({
        mode: "existing",
        target_machine_id: "m-mac",
        rotate_token: false,
      });
    });
  });
});
