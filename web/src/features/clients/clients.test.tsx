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
import ClientsPage from "./index";
import { AskViewport } from "@/components/ui/ask";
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
    clearance_tier: "cloud",
    agent_count: 1,
    allowed_server_count: 2,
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

/** The one control that says and changes what may be used from an outside server. */
function access(row: HTMLElement) {
  return within(row).getByRole("combobox", { name: /What may be used from/ });
}

async function answer(title: string, button: string) {
  const question = await screen.findByRole("alertdialog", { name: title });
  fireEvent.click(within(question).getByRole("button", { name: button }));
}

function openMenu(menu: string, action: string) {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  fireEvent.click(screen.getByRole("menuitem", { name: action }));
}

describe("Access & Roles", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("works out blocked, everything or only some, and checks network addresses", () => {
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

  it("says what may be used from each server, and locks what the device blocks", async () => {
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
    expect(access(ghRow)).toHaveDisplayValue("Only 1 of 2");
    expect(access(screen.getByTestId("matrix-server-filesystem"))).toHaveDisplayValue("Everything");

    const shellRow = screen.getByTestId("matrix-server-shell");
    expect(within(shellRow).getByText("Blocked for this device")).toBeInTheDocument();
    expect(access(shellRow)).toHaveDisplayValue("Blocked");
    expect(access(shellRow)).toBeDisabled();

    fireEvent.click(within(shellRow).getByRole("button", { name: /Choose tools/ }));
    expect(
      within(shellRow).getByRole("checkbox", { name: "Allow tool exec_cmd" })
    ).toBeDisabled();
    expect(within(shellRow).getByText("Can delete or overwrite")).toBeInTheDocument();
    expect(within(shellRow).getAllByText("Blocked for this device")).toHaveLength(2);
  });

  it("asks before blocking a device or opening patient data, and checks network addresses", async () => {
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
    const sent = (path: string) =>
      fetchMock.mock.calls
        .filter(([u, init]) => String(u) === path && init?.method === "PATCH")
        .map(([, init]) => JSON.parse(String(init?.body)) as unknown);

    renderWithQuery(<ClientsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Device settings" }));

    // Backing out changes nothing
    const allowed = screen.getByRole("switch", { name: "Allow MacBook Pro to connect" });
    expect(allowed).toHaveAttribute("aria-checked", "true");
    fireEvent.click(allowed);
    await answer("Block MacBook Pro?", "Cancel");
    expect(sent("/api/v1/machines/m-1")).toEqual([]);

    fireEvent.click(allowed);
    await answer("Block MacBook Pro?", "Block device");
    await waitFor(() => expect(sent("/api/v1/machines/m-1")).toEqual([{ enabled: false }]));

    // Reading patient data is asked about; hiding it is not
    const clearance = "/api/v1/studio/machines/m-1/clearance";
    const patientData = screen.getByLabelText("Patient data on MacBook Pro");
    expect(patientData).toHaveValue("cloud");
    fireEvent.change(patientData, { target: { value: "local-only" } });
    await answer("Let agents on MacBook Pro read patient data?", "Cancel");
    expect(sent(clearance)).toEqual([]);
    fireEvent.change(patientData, { target: { value: "zdr" } });
    await waitFor(() => expect(sent(clearance)).toEqual([{ clearance_tier: "zdr" }]));

    // A wrong address never reaches the server
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Allowed network addresses"), {
      target: { value: "not-a-cidr" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Not a network address: not-a-cidr/)).toBeInTheDocument();
    expect(sent("/api/v1/machines/m-1")).toHaveLength(1);
  });

  it("shows the saved patient data setting", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/v1/machines") {
        return jsonResponse({ items: [makeMachine({ clearance_tier: "local-only" })], total: 1 });
      }
      if (url === "/api/v1/agents") return jsonResponse({ items: [makeAgent()], total: 1 });
      return jsonResponse({});
    });
    renderWithQuery(<ClientsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Device settings" }));
    expect(screen.getByLabelText("Patient data on MacBook Pro")).toHaveValue("local-only");
  });

  it("lists what a role cannot use before what it can", async () => {
    const tool = (name: string, allowed: boolean) => ({
      name,
      full_name: `studio__${name}`,
      description: `About ${name}`,
      roles: { reviewer: allowed },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/v1/machines") return jsonResponse({ items: [makeMachine()], total: 1 });
      if (url === "/api/v1/agents") {
        return jsonResponse({
          items: [makeAgent({ slug: "reviewer", display_name: "Independent Reviewer" })],
          total: 1,
        });
      }
      if (url.endsWith("/role-tools")) {
        return jsonResponse({
          roles: ["reviewer"],
          groups: {
            project_research: [tool("list_reviews", true), tool("save_paper", false)],
            system_config: [],
          },
        });
      }
      return jsonResponse({});
    });
    renderWithQuery(<ClientsPage />);

    const tools = await screen.findByTestId("studio-tools");
    expect(await within(tools).findByText(/1 of 2 tools/)).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Not allowed" })).getByText("Save paper")
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Allowed" })).getByText("List reviews")
    ).toBeInTheDocument();
  });

  it("shows a new token once and never in the list, and replaces one with the chosen overlap", async () => {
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
        if (url === "/api/v1/agents/a-1/tokens?include_revoked=true" && method === "GET") {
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
    fireEvent.click(screen.getByRole("button", { name: "New token" }));
    fireEvent.change(screen.getByLabelText("Token name"), {
      target: { value: "ci-runner" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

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

    // Replace it, and keep the old one working for 15 minutes
    openMenu("Actions for token cursor-laptop", "Replace");
    const replace = await screen.findByRole("dialog", { name: 'Replace token "cursor-laptop"' });
    fireEvent.change(within(replace).getByLabelText("The old token"), { target: { value: "15" } });
    fireEvent.click(within(replace).getByRole("button", { name: "Replace token" }));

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
    fireEvent.change(access(ghRow), { target: { value: "all_tools" } });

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

    // Back to what the server has, which is read again
    await waitFor(() => expect(matrixCalls).toBeGreaterThan(1));
    await waitFor(() =>
      expect(access(screen.getByTestId("matrix-server-github"))).toHaveDisplayValue("Only 1 of 2")
    );
  });

  it("allows a single tool, then blocks the whole server, showing each change at once", async () => {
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
    fireEvent.click(within(ghRow).getByRole("button", { name: /Choose tools/ }));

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
    expect(access(ghRow)).toHaveDisplayValue("Everything");

    fireEvent.change(access(ghRow), { target: { value: "denied" } });

    await waitFor(() => {
      expect(putPayloads).toHaveLength(2);
    });
    expect(putPayloads[1]).toEqual({
      expected_policy_version: 8,
      server_id: "srv-gh",
      rules: [],
    });
    expect(access(ghRow)).toHaveDisplayValue("Blocked");
  });

  it("opens the linked device and role on its tokens, and gives a new device the built-in roles", async () => {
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
        if (url.startsWith("/api/v1/agents/a-2/tokens")) {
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

    // The link from a connection on Connect Agent
    window.history.pushState({}, "", "/clients?machine=m-2&agent=a-2");
    renderWithQuery(<ClientsPage />);

    // Opens that device and role on the Tokens tab
    expect(await screen.findByText(/ors_lab12345/)).toBeInTheDocument();
    await waitFor(() => {
      const tokensTab = screen.getByRole("tab", { name: /Tokens/i });
      expect(tokensTab).toHaveAttribute("aria-selected", "true");
    });

    window.history.pushState({}, "", "/");

    fireEvent.click(screen.getByRole("button", { name: "Add device" }));
    fireEvent.change(screen.getByLabelText("Device name"), {
      target: { value: "Field Laptop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add device" }));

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
});
