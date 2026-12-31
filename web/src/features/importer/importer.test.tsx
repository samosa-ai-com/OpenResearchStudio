import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ImporterPage from "./index";
import { buildCommit, toRows } from "./rows";
import type { ImportParseResponse } from "./types";

const RAW_GITHUB_SECRET = "ghp_super_secret_raw_token_99999";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderImporter() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}
    >
      <MemoryRouter>
        <ImporterPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Import Config", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("imports the chosen servers and never shows a secret", async () => {
    const pastedJson = JSON.stringify({
      mcpServers: {
        github: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          env: {
            GITHUB_PERSONAL_ACCESS_TOKEN: RAW_GITHUB_SECRET,
          },
        },
        filesystem: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
        },
        "extra-http": {
          url: "https://mcp.example.com/mcp",
        },
      },
    });

    const parseResponse = {
      detected_format: "mcp_servers_json",
      warnings: [],
      candidates: [
        {
          source_key: "github",
          slug: "github",
          suggested_rename_slug: null,
          display_name: "GitHub",
          collision_status: "new",
          default_action: "create",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          cwd: null,
          env_refs: {
            GITHUB_PERSONAL_ACCESS_TOKEN: "${secret:GITHUB_TOKEN}",
          },
          url: null,
          headers_refs: {},
          session_mode: "shared_pool",
          startup_mode: "eager",
          detected_secrets: [
            {
              secret_name: "GITHUB_TOKEN",
              field: "env_refs",
              key: "GITHUB_PERSONAL_ACCESS_TOKEN",
              masked_preview: "ghp_••••9999",
              already_in_vault: false,
              reason: "Looks like a GitHub personal access token",
            },
          ],
        },
        {
          source_key: "filesystem",
          slug: "filesystem",
          suggested_rename_slug: "filesystem-2",
          display_name: "Filesystem",
          collision_status: "collision",
          default_action: "skip",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
          cwd: null,
          env_refs: {},
          url: null,
          headers_refs: {},
          session_mode: "shared_pool",
          startup_mode: "eager",
          detected_secrets: [],
        },
        {
          source_key: "extra-http",
          slug: "extra-http",
          suggested_rename_slug: null,
          display_name: "Extra HTTP",
          collision_status: "new",
          default_action: "create",
          transport: "streamable_http",
          command: null,
          args: [],
          cwd: null,
          env_refs: {},
          url: "https://mcp.example.com/mcp",
          headers_refs: {},
          session_mode: "shared_pool",
          startup_mode: "eager",
          detected_secrets: [],
        },
      ],
    };

    const commitResponse = {
      secrets_created: ["GITHUB_TOKEN"],
      imported_count: 2,
      skipped_count: 0,
      failed_count: 0,
      results: [
        { slug: "github", action: "create", status: "imported" },
        { slug: "filesystem-custom", action: "rename", status: "imported" },
      ],
    };

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/importers/parse") {
        return jsonResponse(parseResponse);
      }
      if (url === "/api/v1/importers/commit") {
        return jsonResponse(commitResponse);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderImporter();

    const textarea = screen.getByLabelText("Settings to import");
    fireEvent.change(textarea, { target: { value: pastedJson } });

    fireEvent.click(screen.getByRole("button", { name: "Choose servers" }));

    await waitFor(() => {
      expect(screen.getByTestId("importer-row-github")).toBeInTheDocument();
    });

    // Secret callout shows masked preview and proposed name, NEVER raw secret
    const secretCallout = screen.getByTestId("secrets-callout-github");
    expect(within(secretCallout).getByText("ghp_••••9999")).toBeInTheDocument();
    expect(
      within(secretCallout).getByLabelText(
        "Name in the vault for GITHUB_PERSONAL_ACCESS_TOKEN"
      )
    ).toHaveValue("GITHUB_TOKEN");
    expect(document.body.textContent).not.toContain(RAW_GITHUB_SECRET);

    // One that is there already is left out until it is chosen, and then gets a name of its own
    const filesystem = screen.getByRole("checkbox", { name: "Filesystem" });
    expect(filesystem).not.toBeChecked();
    fireEvent.click(filesystem);
    const shortName = screen.getByLabelText("Short name for Filesystem");
    expect(shortName).toHaveValue("filesystem-2");
    fireEvent.change(shortName, { target: { value: "filesystem-custom" } });

    fireEvent.click(screen.getByRole("checkbox", { name: "Extra HTTP" }));
    fireEvent.click(screen.getByRole("button", { name: "Import 2 servers" }));

    await waitFor(() => {
      expect(screen.getByTestId("importer-commit-summary")).toBeInTheDocument();
    });

    const commitCall = fetchMock.mock.calls.find(
      ([url]) => url === "/api/v1/importers/commit"
    );
    expect(commitCall).toBeDefined();
    const sentBody = JSON.parse(
      (commitCall?.[1] as RequestInit).body as string
    ) as {
      test_before_import: boolean;
      create_secrets: Array<{ name: string; value: string }>;
      items: Array<{ slug: string; action: string }>;
    };

    expect(sentBody.test_before_import).toBe(true);
    expect(sentBody.create_secrets).toEqual([
      { name: "GITHUB_TOKEN", value: RAW_GITHUB_SECRET },
    ]);
    expect(sentBody.items).toEqual([
      expect.objectContaining({ slug: "github", action: "create" }),
      expect.objectContaining({ slug: "filesystem-custom", action: "rename" }),
    ]);

    // What is left to do, and nothing that is done can be sent twice
    const summary = within(screen.getByTestId("importer-commit-summary"));
    expect(summary.getByText("Imported 2 servers")).toBeInTheDocument();
    expect(summary.getByRole("link", { name: "Access & Roles" })).toHaveAttribute(
      "href",
      "/clients"
    );
    expect(screen.queryByRole("checkbox", { name: "GitHub" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  });

  it("says which servers did not work, and why", async () => {
    let resolveCommit!: (res: Response) => void;
    const commitPromise = new Promise<Response>((resolve) => {
      resolveCommit = resolve;
    });

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/importers/parse") {
        return jsonResponse({
          detected_format: "codex_toml",
          warnings: [],
          candidates: [
            {
              source_key: "good",
              slug: "good-srv",
              display_name: "Good Server",
              collision_status: "new",
              default_action: "create",
              transport: "stdio",
              command: "node",
              args: ["server.js"],
              env_refs: {},
              headers_refs: {},
              session_mode: "shared_pool",
              startup_mode: "eager",
              detected_secrets: [],
            },
            {
              source_key: "bad",
              slug: "bad-srv",
              display_name: "Bad Server",
              collision_status: "new",
              default_action: "create",
              transport: "sse",
              url: "http://127.0.0.1:9999/sse",
              env_refs: {},
              headers_refs: {},
              session_mode: "shared_pool",
              startup_mode: "eager",
              detected_secrets: [],
            },
          ],
        });
      }
      if (url === "/api/v1/importers/commit") {
        return commitPromise;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderImporter();

    fireEvent.change(screen.getByLabelText("Settings to import"), {
      target: { value: '[mcp_servers.good]\ncommand = "node"' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Choose servers" }));

    await waitFor(() => {
      expect(screen.getByTestId("importer-row-good")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Import 2 servers" }));

    // Per-row spinners visible while commit is pending
    expect(await screen.findByTestId("row-spinner-good")).toBeInTheDocument();
    expect(screen.getByTestId("row-spinner-bad")).toBeInTheDocument();

    // Resolve with partial failure
    resolveCommit(
      jsonResponse({
        secrets_created: [],
        imported_count: 1,
        skipped_count: 0,
        failed_count: 1,
        results: [
          {
            slug: "good-srv",
            action: "create",
            status: "imported",
            test_result: {
              ok: true,
              total_duration_ms: 42,
              transport_tested: "stdio",
              stages: [
                {
                  stage: "resolve",
                  status: "passed",
                  duration_ms: 2,
                  summary: "ok",
                },
                {
                  stage: "connect",
                  status: "passed",
                  duration_ms: 40,
                  summary: "ok",
                },
              ],
            },
          },
          {
            slug: "bad-srv",
            action: "create",
            status: "failed",
            error: "Connection refused on 127.0.0.1:9999",
            test_result: {
              ok: false,
              total_duration_ms: 15,
              transport_tested: "sse",
              stages: [
                {
                  stage: "connect",
                  status: "failed",
                  duration_ms: 15,
                  summary: "refused",
                  error: "Connection refused",
                },
              ],
            },
          },
        ],
      })
    );

    await waitFor(() => {
      expect(screen.getByTestId("importer-commit-summary")).toBeInTheDocument();
    });

    expect(screen.getByText("Imported 1 server")).toBeInTheDocument();
    expect(screen.getByText("1 did not work")).toBeInTheDocument();
    expect(
      screen.getByText("Connection refused on 127.0.0.1:9999")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("importer-row-good")).getByText("Imported")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("importer-row-bad")).getByText("Did not work")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import 1 server" })).toBeEnabled();
  });

  it("finds the apps on this computer and says when settings cannot be read", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/importers/local-scan") {
        return jsonResponse({
          sources: [
            {
              source_id: "claude_desktop",
              client_type: "claude_desktop",
              display_name: "Claude Desktop",
              path: "/home/user/.config/Claude/claude_desktop_config.json",
              exists: true,
              readable: true,
              server_count: 1,
              error: null,
            },
            {
              source_id: "cursor",
              client_type: "cursor",
              display_name: "Cursor",
              path: "/home/user/.cursor/mcp.json",
              exists: false,
              readable: false,
              server_count: 0,
              error: null,
            },
          ],
        });
      }
      if (url === "/api/v1/importers/parse") {
        return jsonResponse(
          {
            error: {
              code: "IMPORT_PARSE_ERROR",
              message: "Invalid JSON syntax at line 1",
              details: {},
            },
          },
          400
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderImporter();

    fireEvent.click(screen.getByRole("button", { name: "Look for apps" }));
    await waitFor(() => {
      expect(screen.getByText("Claude Desktop")).toBeInTheDocument();
    });
    expect(screen.getByText("Not found: Cursor")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Choose servers from Claude Desktop" })
    ).toBeInTheDocument();

    // Trigger inline parse error
    fireEvent.change(screen.getByLabelText("Settings to import"), {
      target: { value: "{bad json" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Choose servers" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Could not read these settings. Invalid JSON syntax at line 1/
      );
    });
  });

  it("stores a token without the word Bearer and keeps that word in the header", () => {
    const content = JSON.stringify({
      mcpServers: { api: { url: "https://x.org/mcp", headers: { Authorization: "Bearer abc123" } } },
    });
    const parsed: ImportParseResponse = {
      detected_format: "mcp_servers_json",
      warnings: [],
      candidates: [
        {
          source_key: "api",
          slug: "api",
          display_name: "api",
          collision_status: "new",
          default_action: "create",
          transport: "streamable_http",
          args: [],
          url: "https://x.org/mcp",
          env_refs: {},
          headers_refs: { Authorization: "Bearer ${secret:api_authorization}" },
          session_mode: "shared_pool",
          startup_mode: "eager",
          detected_secrets: [
            {
              secret_name: "api_authorization",
              field: "headers_refs",
              key: "Authorization",
              masked_preview: "ab••23",
              already_in_vault: false,
              reason: "Bearer token",
            },
          ],
        },
      ],
    };
    const [row] = toRows(parsed.candidates ?? []);
    row.secrets[0].name = "my_token";
    const { body, unread } = buildCommit([row], parsed, { kind: "inline", content }, true);
    expect(body.create_secrets).toEqual([{ name: "my_token", value: "abc123" }]);
    expect(body.items[0].headers_refs).toEqual({ Authorization: "Bearer ${secret:my_token}" });
    expect(unread).toEqual([]);

    // A value that cannot be found is reported and not left out in silence
    const other = buildCommit([row], parsed, { kind: "inline", content: "// notes" }, true);
    expect(other.body.create_secrets).toEqual([]);
    expect(other.unread).toEqual(["my_token"]);
  });

  it("stores a secret under another name and can skip the test", async () => {
    const rawKey = "sk-dummy-test-key-abcdef123456";
    const pastedJson = JSON.stringify({
      mcpServers: {
        existing: {
          command: "npx",
          args: ["-y", "existing-mcp"],
          env: { API_KEY: rawKey },
        },
      },
    });

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/importers/parse") {
        return jsonResponse({
          detected_format: "mcp_servers_json",
          warnings: ["Deprecated field ignored"],
          candidates: [
            {
              source_key: "existing",
              slug: "existing",
              suggested_rename_slug: "existing-2",
              display_name: "Existing Server",
              collision_status: "collision",
              default_action: "skip",
              transport: "stdio",
              command: "npx",
              args: ["-y", "existing-mcp"],
              cwd: null,
              env_refs: { API_KEY: "${secret:EXISTING_API_KEY}" },
              url: null,
              headers_refs: {},
              session_mode: "shared_pool",
              startup_mode: "eager",
              detected_secrets: [
                {
                  secret_name: "EXISTING_API_KEY",
                  field: "env_refs",
                  key: "API_KEY",
                  masked_preview: "sk-d••••3456",
                  already_in_vault: false,
                  reason: "Looks like an API key",
                },
              ],
            },
          ],
        });
      }
      if (url === "/api/v1/importers/commit") {
        return jsonResponse({
          secrets_created: ["CUSTOM_API_KEY"],
          imported_count: 1,
          skipped_count: 0,
          failed_count: 0,
          results: [{ slug: "existing-2", action: "rename", status: "imported" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderImporter();

    fireEvent.change(screen.getByLabelText("Settings to import"), {
      target: { value: pastedJson },
    });
    fireEvent.click(screen.getByRole("button", { name: "Choose servers" }));

    const row = await screen.findByTestId("importer-row-existing");
    expect(
      within(row).getByText("You already have one with this name")
    ).toBeInTheDocument();
    expect(screen.getByText("Deprecated field ignored")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(rawKey);

    fireEvent.click(within(row).getByRole("checkbox", { name: "Existing Server" }));
    const secretNameInput = within(row).getByLabelText(
      "Name in the vault for API_KEY"
    );
    fireEvent.change(secretNameInput, { target: { value: "CUSTOM_API_KEY" } });

    fireEvent.click(screen.getByRole("checkbox", { name: /Test each one first/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 server" }));

    await waitFor(() => {
      expect(screen.getByTestId("importer-commit-summary")).toBeInTheDocument();
    });

    const commitCall = fetchMock.mock.calls.find(
      ([url]) => url === "/api/v1/importers/commit"
    );
    const sentBody = JSON.parse(
      (commitCall?.[1] as RequestInit).body as string
    ) as {
      test_before_import: boolean;
      create_secrets: Array<{ name: string; value: string }>;
      items: Array<{ slug: string; action: string; env_refs: Record<string, string> }>;
    };
    expect(sentBody.test_before_import).toBe(false);
    expect(sentBody.create_secrets).toEqual([
      { name: "CUSTOM_API_KEY", value: rawKey },
    ]);
    expect(sentBody.items[0].env_refs.API_KEY).toBe("${secret:CUSTOM_API_KEY}");
  });
});
