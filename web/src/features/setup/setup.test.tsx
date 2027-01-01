import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SetupPage from "./index";

class MockEventSource {
  static instances: MockEventSource[] = [];
  static readonly CLOSED = 2;
  readonly url: string;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(ev: MessageEvent<string>) => void>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: MessageEvent<string>) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  emit(type: string, payload: unknown) {
    const list = this.listeners.get(type) ?? [];
    const ev = new MessageEvent("message", {
      data: JSON.stringify(payload),
      lastEventId: "evt-1",
    });
    for (const cb of list) cb(ev);
  }

  close() {
    this.readyState = MockEventSource.CLOSED;
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createMockSettings(overrides: Record<string, unknown> = {}) {
  return {
    admin_session_ttl_hours: 24,
    allowed_hosts: [],
    allowed_origins: [],
    audit_max_rows: 10000,
    audit_retention_days: 30,
    bind_host: "127.0.0.1",
    bind_port: 8790,
    global_max_sessions: 32,
    idle_session_timeout_s: 300,
    lan_mode_enabled: false,
    network_info: {
      candidate_urls: [
        { kind: "loopback", label: "Localhost", url: "http://127.0.0.1:8790" },
        { kind: "lan_ip", label: "LAN IPv4", url: "http://192.168.1.42:8790" },
        { kind: "mdns", label: "mDNS", url: "http://my-host.local:8790" },
      ],
      data_dir: "/tmp/ors",
      detected_hostname: "my-host",
      detected_lan_ips: ["192.168.1.42"],
      detected_mdns_host: "my-host.local",
      effective_bind_host: "127.0.0.1",
      effective_bind_port: 8790,
      effective_scheme: "http",
      in_container: false,
      password_set: false,
      restart_required: false,
      version: "0.23.0",
    },
    setup_completed: false,
    theme_preference: "system",
    tls_cert_path: null,
    tls_enabled: false,
    tls_key_path: null,
    update_check_enabled: false,
    updated_at: "2026-12-30T00:00:00Z",
    ...overrides,
  };
}

function renderSetup() {
  return render(
    <MemoryRouter initialEntries={["/setup"]}>
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/" element={<div data-testid="dashboard-page">Dashboard</div>} />
        <Route path="/snippets" element={<div data-testid="snippets-page">Snippets</div>} />
        <Route path="/clients" element={<div data-testid="clients-page">Clients</div>} />
        <Route path="/servers" element={<div data-testid="servers-page">Servers</div>} />
        <Route path="/import" element={<div data-testid="import-page">Import</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe("SetupPage researcher-first wizard", () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal("EventSource", MockEventSource);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("walks through Research Fields, Connect Your Agent, System Readiness, and Network & Tools", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/status" && method === "GET") {
        return jsonResponse({
          auth_mode: "loopback_unlocked",
          authenticated: true,
          lan_mode_enabled: false,
          password_set: false,
          password_updated_at: null,
          setup_completed: false,
        });
      }
      if (url === "/api/v1/settings" && method === "GET") {
        return jsonResponse(createMockSettings());
      }
      if (url === "/api/v1/studio/domain-packs" && method === "GET") {
        return jsonResponse({
          domain_packs: [
            {
              id: "biomedical-engineering",
              group: "health_life",
              label: "Biomedical Engineering & Clinical AI",
              short_label: "Biomedical",
              description: "Clinical AI & biosignals.",
              skills_count: 10,
              journals_count: 8,
              checklists_count: 8,
            },
            {
              id: "mathematics",
              group: "math_computing",
              label: "Mathematics & Computational Theory",
              short_label: "Mathematics",
              description: "Proofs & combinatorics.",
              skills_count: 7,
              journals_count: 7,
              checklists_count: 3,
            },
          ],
          enabled_domain_packs: ["biomedical-engineering", "mathematics"],
        });
      }
      if (url === "/api/v1/studio/preferences" && method === "PUT") {
        return jsonResponse({ preferences: { fields_onboarding_completed: true } });
      }
      if (url === "/api/v1/agents" && method === "GET") {
        return jsonResponse({
          items: [
            {
              id: "agent-lead",
              machine_id: "mach-local",
              machine_slug: "local",
              machine_display_name: "Local Workstation",
              slug: "lead-researcher",
              display_name: "Lead Researcher",
              client_type: "custom",
              discovery_mode: "direct",
              enabled: true,
              pinned_tools: [],
              active_token_count: 0,
              effective_server_count: 0,
              effective_tool_count: 0,
              last_seen_at: null,
              created_at: "2026-12-30T00:00:00Z",
              updated_at: "2026-12-30T00:00:00Z",
            },
          ],
          total: 1,
        });
      }
      if (url === "/api/v1/agents/agent-lead/tokens" && method === "POST") {
        return jsonResponse(
          {
            token_record: {
              id: "tok-1",
              agent_id: "agent-lead",
              label: "setup-wizard:codex",
              token_prefix: "ors_test1234",
              expires_at: null,
              revoked_at: null,
              last_used_at: null,
              last_ip: null,
              created_at: "2026-12-30T00:00:00Z",
            },
            token: "ors_test1234_secret_value",
          },
          201
        );
      }
      if (url === "/api/v1/studio/doctor" && method === "GET") {
        return jsonResponse({
          version: "0.23.0",
          platform: "linux",
          status: "warn",
          checks: [
            { name: "python", status: "ok", message: "Python 3.12.8", details: {} },
            { name: "uv", status: "ok", message: "uv 0.5.0", details: {} },
            { name: "git", status: "ok", message: "git version 2.43.0", details: {} },
            { name: "bundled_assets", status: "ok", message: "12 domain packs, 1319 skills", details: {} },
            { name: "vault", status: "ok", message: "Vault ready", details: {} },
            { name: "database", status: "ok", message: "SQLite integrity ok", details: {} },
          ],
          research_tools: [
            {
              tool: "pdftotext",
              label: "pdftotext",
              installed: true,
              path: "/usr/bin/pdftotext",
              needed_for: "reading PDFs and checking them for patient data",
              install_command: "sudo apt install poppler-utils",
            },
            {
              tool: "pandoc",
              label: "pandoc",
              installed: false,
              path: null,
              needed_for: "exporting manuscripts to Word",
              install_command: "sudo apt install pandoc",
            },
          ],
        });
      }
      if (url === "/api/v1/studio/mcp-presets" && method === "GET") {
        return jsonResponse({
          presets: [
            {
              id: "pubmed",
              slug: "pubmed",
              display_name: "PubMed",
              description: "Search PubMed abstracts.",
              category: "literature",
              transport: "stdio",
              command: "uvx",
              args: [],
              url: null,
              env_refs: {},
              headers_refs: {},
              required_secrets: [],
              essential: true,
              requires_api_key: false,
              needs_path_config: false,
              startup_mode: "lazy",
              recommended_roles: ["lead-researcher"],
              tags: [],
              host_locality_notice: null,
              docs_url: null,
              installed: false,
              server_id: null,
              enabled: false,
              runtime_ready: true,
              runtime_detail: "Ready",
            },
          ],
          total: 1,
        });
      }
      if (url === "/api/v1/auth/password" && method === "POST") {
        return jsonResponse({
          password_set: true,
          password_updated_at: "2026-12-30T00:00:00Z",
          session_issued: true,
        });
      }
      if (url === "/api/v1/settings" && method === "PATCH") {
        return jsonResponse(createMockSettings({ setup_completed: true }));
      }
      return jsonResponse({ error: { code: "NOT_FOUND", message: url } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderSetup();

    // Header uses OpenResearchStudio branding
    expect(
      await screen.findByText(/OpenResearchStudio — Setup Wizard/i)
    ).toBeInTheDocument();

    // Step 1 — Research Fields
    expect(
      await screen.findByText(/Step 1 — Choose Your Active Research Fields/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("step1-save-fields-btn"));

    // Step 2 — Connect Your Agent
    expect(
      await screen.findByText(/Step 2 — Connect Your AI Coding Agent/i)
    ).toBeInTheDocument();
    expect(screen.getByTestId("setup-agent-cli-cmd")).toHaveTextContent(
      "ors setup-agent claude-code"
    );
    fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
    expect(screen.getByTestId("setup-agent-cli-cmd")).toHaveTextContent(
      "ors setup-agent codex"
    );

    // Switch to Option B tab to mint one-time token and verify prefix notice
    fireEvent.click(screen.getByRole("tab", { name: /Option B/i }));
    await waitFor(() => {
      expect(screen.getByTestId("setup-mint-token-btn")).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId("setup-mint-token-btn"));
    expect(await screen.findByTestId("setup-minted-token-notice")).toHaveTextContent(
      "ors_test1234"
    );

    // SSE client.connected pulse flips to Connected ✓
    expect(screen.getByTestId("connection-pulse")).toHaveTextContent("Waiting to connect…");
    act(() => {
      const es = MockEventSource.instances[MockEventSource.instances.length - 1];
      es.emit("client.connected", {
        ts: "2026-12-30T00:01:00Z",
        machine_id: "mach-local",
        machine_slug: "local",
        machine_display_name: "Local Workstation",
        agent_id: "agent-lead",
        agent_slug: "lead-researcher",
        agent_display_name: "Lead Researcher",
        token_prefix: "ors_test1234",
        transport: "streamable_http",
        client_ip: "127.0.0.1",
        client_name: "Codex",
        client_version: "1.0.0",
        protocol_version: "2025-11-25",
      });
    });
    expect(screen.getByTestId("connection-pulse")).toHaveTextContent("Connected ✓");

    fireEvent.click(screen.getByTestId("step2-continue-btn"));

    // Step 3 — System Readiness
    expect(
      await screen.findByText(/Step 3 — System Readiness/i)
    ).toBeInTheDocument();
    expect(await screen.findByTestId("tool-status-pdftotext")).toHaveTextContent("Ready");
    expect(screen.getByTestId("tool-status-pandoc")).toHaveTextContent(
      "sudo apt install pandoc"
    );
    expect(screen.getByTestId("ask-agent-install-tools")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("step3-continue-btn"));

    // Step 4 — Network & Tools (Optional)
    expect(
      await screen.findByText(/Step 4 — Network Access & Research MCPs/i)
    ).toBeInTheDocument();
    expect(screen.getByTestId("tls-badge")).toHaveTextContent("Plain HTTP (No TLS)");

    // LAN password validation
    fireEvent.click(screen.getByRole("radio", { name: /LAN \/ Tailscale/i }));
    expect(screen.getByText("http://192.168.1.42:8790")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Save Network Settings/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 8 characters/i);

    fireEvent.change(screen.getByLabelText(/Admin password \(min 8 characters\)/i), {
      target: { value: "supersecret123" },
    });
    fireEvent.change(screen.getByLabelText(/Confirm admin password/i), {
      target: { value: "supersecret123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Network Settings/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/password",
        expect.objectContaining({ method: "POST" })
      );
    });

    // Switch to Research MCP Presets tab
    fireEvent.click(screen.getByRole("tab", { name: /Research MCP Presets/i }));
    expect(await screen.findByText("PubMed")).toBeInTheDocument();

    // Finish wizard -> navigates to /
    fireEvent.click(screen.getByTestId("finish-setup-btn"));
    expect(await screen.findByTestId("dashboard-page")).toBeInTheDocument();
  });
});
