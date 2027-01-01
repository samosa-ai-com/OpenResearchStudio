import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "./index";
import type { ApiSchemas } from "@/lib/api";

type SecretListResponseDTO = ApiSchemas["SecretListResponseDTO"];
type SettingsResponseDTO = ApiSchemas["SettingsResponseDTO"];
type AuthStatusResponse = ApiSchemas["AuthStatusResponse"];

function makeSecretsResponse(): SecretListResponseDTO {
  return {
    items: [
      {
        name: "GITHUB_TOKEN",
        backend: "keychain",
        masked_indicator: "••••••••",
        description: "GitHub PAT",
        created_at: "2026-12-16T00:00:00Z",
        updated_at: "2026-12-16T00:00:00Z",
        referenced_by: [
          {
            server_id: "srv-1",
            server_slug: "github",
            server_display_name: "GitHub MCP",
            field: "env_refs",
            key: "GITHUB_PERSONAL_ACCESS_TOKEN",
          },
        ],
      },
    ],
    total: 1,
    vault_health: {
      active_backend: "keychain",
      available: true,
      banner_title: "OS Keychain Active",
      detail: "Secrets are stored in the OS keychain.",
      env_file_available: true,
      env_file_detail: "Fallback .env file not required.",
    },
  };
}

function makeSettingsResponse(
  overrides: Partial<SettingsResponseDTO> = {}
): SettingsResponseDTO {
  return {
    bind_host: "127.0.0.1",
    bind_port: 8790,
    lan_mode_enabled: false,
    allowed_hosts: ["127.0.0.1", "localhost"],
    allowed_origins: ["http://localhost:8790"],
    tls_enabled: false,
    tls_cert_path: null,
    tls_key_path: null,
    admin_session_ttl_hours: 24,
    audit_max_rows: 100000,
    audit_retention_days: 90,
    global_max_sessions: 100,
    idle_session_timeout_s: 3600,
    setup_completed: true,
    theme_preference: "system",
    update_check_enabled: false,
    updated_at: "2026-12-16T00:00:00Z",
    network_info: {
      candidate_urls: [],
      data_dir: "/tmp/ors",
      detected_hostname: "dev-host",
      detected_lan_ips: ["192.168.1.10"],
      detected_mdns_host: "dev-host.local",
      effective_bind_host: "127.0.0.1",
      effective_bind_port: 8790,
      effective_scheme: "http",
      in_container: false,
      password_set: false,
      restart_required: false,
      version: "1.0.0",
    },
    ...overrides,
  };
}

function makeAuthStatus(): AuthStatusResponse {
  return {
    auth_mode: "loopback_unlocked",
    authenticated: true,
    lan_mode_enabled: false,
    password_set: false,
    password_updated_at: null,
    session: null,
    setup_completed: true,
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
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("SettingsPage (Screen 9)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders masked secrets table, vault health banner, and clears secret value on submit", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/secrets" && method === "GET") {
        return jsonResponse(makeSecretsResponse());
      }
      if (url === "/api/v1/secrets/OPENAI_KEY" && method === "PUT") {
        return jsonResponse({
          reloaded_servers: ["openai"],
          secret: {
            name: "OPENAI_KEY",
            backend: "keychain",
            masked_indicator: "••••••••",
            description: null,
            created_at: "2026-12-16T00:00:00Z",
            updated_at: "2026-12-16T00:00:00Z",
            referenced_by: [],
          },
        });
      }
      if (url === "/api/v1/settings") {
        return jsonResponse(makeSettingsResponse());
      }
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      if (url === "/api/v1/auth/status") {
        return jsonResponse(makeAuthStatus());
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /secrets vault/i }));

    expect(await screen.findByText("OS Keychain Active")).toBeInTheDocument();
    expect(screen.getByText("GITHUB_TOKEN")).toBeInTheDocument();
    expect(screen.getByText("••••••••")).toBeInTheDocument();
    expect(screen.getByText("github")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Add Secret/i }));
    const nameInput = screen.getByLabelText("Secret Name") as HTMLInputElement;
    const valueInput = screen.getByLabelText("Secret Value") as HTMLInputElement;
    expect(valueInput.type).toBe("password");

    fireEvent.change(nameInput, { target: { value: "OPENAI_KEY" } });
    fireEvent.change(valueInput, { target: { value: "sk-super-secret-value" } });
    fireEvent.click(screen.getByRole("button", { name: /save secret/i }));

    await waitFor(() => {
      expect(valueInput.value).toBe("");
    });

    const putCall = fetchMock.mock.calls.find(
      ([u, i]) => u === "/api/v1/secrets/OPENAI_KEY" && i?.method === "PUT"
    );
    expect(putCall).toBeDefined();
    expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
      value: "sk-super-secret-value",
      description: null,
    });
  });

  it("previews bulk-env secret count and submits bulk-env payload", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/secrets" && method === "GET") {
        return jsonResponse(makeSecretsResponse());
      }
      if (url === "/api/v1/secrets/bulk-env" && method === "POST") {
        return jsonResponse({
          created: ["ALPHA_KEY", "BETA_KEY"],
          updated: [],
          skipped: [],
          errors: [],
          reloaded_servers: [],
        });
      }
      if (url === "/api/v1/settings") {
        return jsonResponse(makeSettingsResponse());
      }
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      if (url === "/api/v1/auth/status") {
        return jsonResponse(makeAuthStatus());
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /secrets vault/i }));

    fireEvent.click(await screen.findByRole("button", { name: /Bulk \.env Paste/i }));
    const textarea = await screen.findByLabelText("Paste .env lines");
    fireEvent.change(textarea, {
      target: {
        value: "# comment\nALPHA_KEY=val1\nexport BETA_KEY=val2\nbadline",
      },
    });

    expect(screen.getByTestId("bulk-env-preview-count")).toHaveTextContent(
      "2 secrets detected · 1 invalid"
    );

    fireEvent.click(
      screen.getByRole("button", { name: /import \.env secrets/i })
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) => u === "/api/v1/secrets/bulk-env" && i?.method === "POST"
        )
      ).toBe(true);
    });
  });

  it("saves settings payload, shows restart_required badge, and renders export/import buttons", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/secrets") {
        return jsonResponse(makeSecretsResponse());
      }
      if (url === "/api/v1/settings" && method === "GET") {
        return jsonResponse(makeSettingsResponse());
      }
      if (url === "/api/v1/settings" && method === "PATCH") {
        const current = makeSettingsResponse({
          bind_host: "0.0.0.0",
          lan_mode_enabled: true,
        });
        current.network_info.restart_required = true;
        return jsonResponse(current);
      }
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      if (url === "/api/v1/auth/status") {
        return jsonResponse(makeAuthStatus());
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /network & access/i }));

    const bindHostInput = (await screen.findByLabelText(
      "Bind Host"
    )) as HTMLInputElement;
    fireEvent.change(bindHostInput, { target: { value: "0.0.0.0" } });
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() => {
      expect(screen.getByText(/restart required/i)).toBeInTheDocument();
    });

    const patchCall = fetchMock.mock.calls.find(
      ([u, i]) => u === "/api/v1/settings" && i?.method === "PATCH"
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
      bind_host: "0.0.0.0",
      bind_port: 8790,
    });

    fireEvent.click(screen.getByRole("tab", { name: /backups/i }));
    expect(
      await screen.findByRole("button", { name: /export yaml/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /export json/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sqlite database/i })
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /restore or import ors backup/i })
    );
    expect(
      await screen.findByRole("button", { name: /validate import \(dry run\)/i })
    ).toBeInTheDocument();
  });

  it("displays rate-limit error on admin password endpoint and in-use error on secret delete", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/secrets" && method === "GET") {
        return jsonResponse(makeSecretsResponse());
      }
      if (url === "/api/v1/secrets/GITHUB_TOKEN" && method === "DELETE") {
        return jsonResponse(
          {
            error: {
              code: "SECRET_IN_USE",
              message: "Secret GITHUB_TOKEN is referenced by github",
            },
          },
          409
        );
      }
      if (url === "/api/v1/settings") {
        return jsonResponse(makeSettingsResponse());
      }
      if (url === "/api/v1/auth/status") {
        return jsonResponse(makeAuthStatus());
      }
      if (url === "/api/v1/auth/password" && method === "POST") {
        return jsonResponse(
          {
            error: {
              code: "RATE_LIMITED",
              message: "Too many attempts",
              details: { retry_after_s: 30 },
            },
          },
          429
        );
      }
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /secrets vault/i }));

    const deleteBtn = await screen.findByRole("button", {
      name: /delete secret github_token/i,
    });
    fireEvent.click(deleteBtn);

    expect(
      await screen.findByText(/secret github_token is referenced by github/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /force delete/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /admin password/i }));
    fireEvent.change(await screen.findByLabelText(/new password \(min 8/i), {
      target: { value: "correct-horse-battery" },
    });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), {
      target: { value: "correct-horse-battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^set password$/i }));

    expect(
      await screen.findByText(/rate limited: too many attempts \(retry in 30s\)/i)
    ).toBeInTheDocument();
  });

  it("renders compact Studio Defaults with hidden descriptions toggle, inline default field, and compact language switcher", async () => {
    let savedPayload: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/studio/preferences" && method === "GET") {
        return jsonResponse({
          preferences: {
            active_model_preset: "byok",
            preset_base_urls: {},
            include_non_english_skills: false,
            default_domain_pack: "biomedical-engineering",
            enabled_domain_packs: ["biomedical-engineering"],
            allow_remote_job_exec: false,
            allowed_data_roots: [],
          },
        });
      }
      if (url === "/api/v1/studio/preferences" && method === "PUT") {
        savedPayload = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ preferences: savedPayload });
      }
      if (url === "/api/v1/studio/domain-packs") {
        return jsonResponse({
          domain_packs: [
            {
              id: "biomedical-engineering",
              label: "Biomedical Engineering & Clinical AI",
              short_label: "Biomedical",
              description: "Clinical studies and biosignals.",
              group: "health_life",
              skills_count: 563,
              journals_count: 10,
              checklists_count: 4,
              enabled: true,
            },
            {
              id: "mathematics",
              label: "Mathematics & Computational Theory",
              short_label: "Mathematics",
              description: "Proofs and combinatorics.",
              group: "math_computing",
              skills_count: 8,
              journals_count: 7,
              checklists_count: 3,
              enabled: false,
            },
          ],
        });
      }
      if (url === "/api/v1/secrets") return jsonResponse(makeSecretsResponse());
      if (url === "/api/v1/settings") return jsonResponse(makeSettingsResponse());
      if (url === "/api/v1/auth/status") return jsonResponse(makeAuthStatus());
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /studio defaults/i }));

    const biomedCard = await screen.findByTestId("toggle-field-pack-biomedical-engineering");
    expect(biomedCard).toHaveTextContent("Biomedical Engineering & Clinical AI");
    expect(biomedCard).toHaveTextContent("563 skills · 10 venues · 4 checklists");
    // Descriptions hidden by default
    expect(screen.queryByText("Clinical studies and biosignals.")).not.toBeInTheDocument();

    // Toggling Show descriptions reveals them
    fireEvent.click(screen.getByRole("button", { name: /show descriptions/i }));
    expect(screen.getByText("Clinical studies and biosignals.")).toBeInTheDocument();

    // Enable Mathematics, flip Skill Language to Include Non-English, and save
    fireEvent.click(screen.getByTestId("toggle-field-pack-mathematics"));
    fireEvent.click(screen.getByRole("radio", { name: "Include Non-English" }));
    fireEvent.click(screen.getByRole("button", { name: /save defaults/i }));

    await waitFor(() => {
      expect(savedPayload).toMatchObject({
        include_non_english_skills: true,
        enabled_domain_packs: ["biomedical-engineering", "mathematics"],
        default_domain_pack: "biomedical-engineering",
      });
    });
  });

  it("shows Live Running Gateway State and matches saved settings to live state on mismatch", async () => {
    let patchedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/settings" && method === "GET") {
        return jsonResponse(
          makeSettingsResponse({
            bind_host: "127.0.0.1",
            bind_port: 8790,
            lan_mode_enabled: false,
            network_info: {
              effective_bind_host: "0.0.0.0",
              effective_bind_port: 8790,
              effective_scheme: "http",
              bind_host_source: "cli",
              bind_port_source: "default",
              detected_lan_ips: ["100.64.0.12"],
              detected_hostname: "studio-host",
              detected_mdns_host: "studio-host.local",
              candidate_urls: [
                { label: "Localhost (127.0.0.1)", url: "http://127.0.0.1:8790", kind: "loopback" },
                { label: "Tailscale IP (100.64.0.12)", url: "http://100.64.0.12:8790", kind: "lan_ip" },
              ],
              restart_required: true,
              password_set: true,
              version: "0.23.0",
              data_dir: "/tmp/ors",
              in_container: false,
            } as unknown as SettingsResponseDTO["network_info"],
          })
        );
      }
      if (url === "/api/v1/settings" && method === "PATCH") {
        patchedBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse(
          makeSettingsResponse({
            bind_host: "0.0.0.0",
            bind_port: 8790,
            lan_mode_enabled: true,
            network_info: {
              effective_bind_host: "0.0.0.0",
              effective_bind_port: 8790,
              effective_scheme: "http",
              bind_host_source: "cli",
              bind_port_source: "default",
              detected_lan_ips: ["100.64.0.12"],
              detected_hostname: "studio-host",
              detected_mdns_host: "studio-host.local",
              candidate_urls: [],
              restart_required: false,
              password_set: true,
              version: "0.23.0",
              data_dir: "/tmp/ors",
              in_container: false,
            } as unknown as SettingsResponseDTO["network_info"],
          })
        );
      }
      if (url === "/api/v1/secrets") return jsonResponse(makeSecretsResponse());
      if (url === "/api/v1/auth/status") return jsonResponse(makeAuthStatus());
      if (url === "/api/v1/studio/preferences") return jsonResponse({ preferences: {} });
      if (url === "/api/v1/studio/domain-packs") return jsonResponse({ domain_packs: [] });
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /network/i }));

    expect(await screen.findByTestId("live-gateway-state-panel")).toBeInTheDocument();
    expect(screen.getByText(/LAN \/ Tailscale reachable/i)).toBeInTheDocument();
    expect(screen.getByText(/Source: CLI \/ Service flag/i)).toBeInTheDocument();
    expect(screen.getByTestId("gateway-mismatch-banner")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("match-saved-to-live-btn"));
    await waitFor(() => {
      expect(patchedBody).toEqual({
        bind_host: "0.0.0.0",
        bind_port: 8790,
        lan_mode_enabled: true,
      });
    });
  });

  it("disables Match Saved Settings button when LAN is active without an admin password", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/settings") {
        return jsonResponse(
          makeSettingsResponse({
            bind_host: "127.0.0.1",
            bind_port: 8790,
            lan_mode_enabled: false,
            network_info: {
              effective_bind_host: "0.0.0.0",
              effective_bind_port: 8790,
              effective_scheme: "http",
              bind_host_source: "cli",
              bind_port_source: "cli",
              detected_lan_ips: ["100.64.0.12"],
              detected_hostname: "studio-host",
              detected_mdns_host: "studio-host.local",
              candidate_urls: [
                { label: "Localhost", url: "http://127.0.0.1:8790", kind: "loopback" },
                { label: "Tailscale", url: "http://100.64.0.12:8790", kind: "lan_ip" },
              ],
              restart_required: true,
              password_set: false,
              version: "0.23.0",
              data_dir: "/tmp/ors",
              in_container: false,
            } as unknown as SettingsResponseDTO["network_info"],
          })
        );
      }
      if (url === "/api/v1/secrets") return jsonResponse(makeSecretsResponse());
      if (url === "/api/v1/auth/status") return jsonResponse(makeAuthStatus());
      if (url === "/api/v1/studio/preferences") return jsonResponse({ preferences: {} });
      if (url === "/api/v1/studio/domain-packs") return jsonResponse({ domain_packs: [] });
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /network/i }));

    const matchBtn = await screen.findByTestId("match-saved-to-live-btn");
    expect(matchBtn).toBeDisabled();
    expect(screen.getByRole("link", { name: "Security" })).toHaveAttribute(
      "href",
      "/settings?tab=security"
    );
  });

  it("renders dedicated Send Feedback sub-setting tab and submits feedback inline", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/studio/telemetry/feedback" && method === "POST") {
        return jsonResponse({ sent: true, feedback_id: 42 });
      }
      if (url === "/api/v1/settings") return jsonResponse(makeSettingsResponse());
      if (url === "/api/v1/secrets") return jsonResponse(makeSecretsResponse());
      if (url === "/api/v1/auth/status") return jsonResponse(makeAuthStatus());
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({ active_preset_id: "byok", presets: [], snippets: {}, preferences: {} });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: /send feedback/i }));

    expect(await screen.findByTestId("feedback-settings-section")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("feedback-category-feature_request"));
    fireEvent.change(screen.getByTestId("feedback-message-input"), {
      target: { value: "Loving the new dedicated feedback tab!" },
    });
    fireEvent.click(screen.getByTestId("feedback-submit-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("feedback-success")).toBeInTheDocument();
    });

    const feedbackCall = fetchMock.mock.calls.find(
      ([u, i]) => u === "/api/v1/studio/telemetry/feedback" && i?.method === "POST"
    );
    expect(feedbackCall).toBeDefined();
    expect(JSON.parse(String(feedbackCall?.[1]?.body))).toEqual({
      category: "feature_request",
      sentiment: "neutral",
      surface: "settings",
      message: "Loving the new dedicated feedback tab!",
    });
  });
});
