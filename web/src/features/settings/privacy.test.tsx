import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FirstRunPrivacyDialog, type TelemetryStatusResponse } from "@/features/shell/FirstRunPrivacyDialog";
import SettingsPage from "./index";

function makeTelemetryStatus(
  overrides: Partial<TelemetryStatusResponse> = {}
): TelemetryStatusResponse {
  return {
    configured_in_build: true,
    env_disabled: false,
    env_disabled_reason: null,
    terms_accepted: false,
    telemetry_enabled: true,
    effective_active: false,
    policy_version: 1,
    schema_version: 1,
    platform: "linux",
    device_class: "desktop",
    registered: false,
    install_id_preview: null,
    region: null,
    last_flush_at: null,
    queued_count: 0,
    requested_air_tiers: [],
    recent_payloads: [
      {
        id: "evt-1",
        name: "app_start",
        ts: 1763700000000,
        session_id: "sess-1",
        props: { platform: "linux", runtime: "wheel", bind_scope: "loopback", has_projects: false },
        status: "sent",
        sent_at: "2026-12-31T00:00:00Z",
      },
    ],
    schema: [
      {
        event: "app_start",
        props: [
          { name: "platform", optional: false, kind: "words", allowed_values: ["linux", "macos", "windows"] },
          { name: "has_projects", optional: false, kind: "bool" },
        ],
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderWithQuery(ui: React.ReactElement, initialEntries = ["/"]) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("FirstRunPrivacyDialog & Privacy Settings & Coming Soon AIR cards", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("requires Terms & Disclaimer acceptance, allows reading legal docs inline, and submits opted-out telemetry", async () => {
    let postedBody: unknown = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/studio/telemetry/status") {
        return jsonResponse(makeTelemetryStatus({ terms_accepted: false }));
      }
      if (url === "/api/v1/studio/legal") {
        return jsonResponse({
          policy_version: 1,
          effective_date: "2027-01-01",
          effective_date_display: "1 January 2027",
          publisher: "Samosa AI Private Limited",
          registered_office: "Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India",
          contact_email: "contact@samosa-ai.com",
          website: "https://samosa-ai.com",
          license: "AGPL-3.0-or-later",
          terms_accepted: false,
          accepted_version: 0,
          accepted_at: null,
          documents: [
            {
              id: "terms",
              title: "Terms of Service",
              short_title: "Terms",
              summary: "Eligibility and liability cap.",
              last_updated: "2027-01-01",
              content: "## Terms of Service\n\nTotal aggregate liability is capped at USD $100.",
            },
            {
              id: "disclaimer",
              title: "Research Integrity & AI Disclaimer",
              short_title: "Research Disclaimer",
              summary: "AI hallucinations and IRB/HIPAA notice.",
              last_updated: "2027-01-01",
              content: "## Disclaimer\n\nNot a Business Associate Agreement (BAA).",
            },
          ],
        });
      }
      if (url === "/api/v1/studio/telemetry/consent" && init?.method === "POST") {
        postedBody = JSON.parse(String(init.body));
        return jsonResponse(makeTelemetryStatus({ terms_accepted: true, telemetry_enabled: false }));
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<FirstRunPrivacyDialog enabled />);
    expect(await screen.findByTestId("first-run-privacy-dialog")).toBeInTheDocument();

    const termsCheckbox = screen.getByTestId("first-run-terms-checkbox");
    const telemetryCheckbox = screen.getByTestId("first-run-telemetry-checkbox");
    const acceptBtn = screen.getByTestId("first-run-accept-btn");

    expect(termsCheckbox).not.toBeChecked();
    expect(telemetryCheckbox).toBeChecked();
    expect(acceptBtn).toBeDisabled();
    expect(screen.getByText(/Zero research data/i)).toBeInTheDocument();

    // Expand an inline legal document before accepting
    const disclaimerToggle = await screen.findByTestId("first-run-legal-doc-disclaimer");
    fireEvent.click(disclaimerToggle);
    expect(await screen.findByTestId("first-run-legal-content-disclaimer")).toHaveTextContent(
      /Business Associate Agreement/i
    );

    // Check required Terms box and uncheck optional telemetry
    fireEvent.click(termsCheckbox);
    expect(acceptBtn).toBeEnabled();

    fireEvent.click(telemetryCheckbox);
    expect(telemetryCheckbox).not.toBeChecked();

    fireEvent.click(acceptBtn);
    await waitFor(() => {
      expect(postedBody).toEqual({
        terms_accepted: true,
        telemetry_enabled: false,
        surface: "first_run",
      });
    });
  });

  it("renders Settings Privacy tab with toggle, never-collected list, and payload inspector", async () => {
    let lastToggle: unknown = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/studio/telemetry/status") {
        return jsonResponse(makeTelemetryStatus({ terms_accepted: true, telemetry_enabled: true }));
      }
      if (url === "/api/v1/studio/telemetry/consent" && init?.method === "POST") {
        lastToggle = JSON.parse(String(init.body));
        return jsonResponse(makeTelemetryStatus({ terms_accepted: true, telemetry_enabled: false }));
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />, ["/settings?tab=privacy"]);
    const detailsToggle = await screen.findByTestId("toggle-privacy-details-list");
    expect(detailsToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(detailsToggle);
    expect(await screen.findByText(/What We NEVER Collect/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Inspect Recent Payloads/i }));
    expect(await screen.findByTestId("privacy-recent-payloads")).toHaveTextContent("app_start");

    fireEvent.click(screen.getByTestId("privacy-telemetry-toggle"));
    await waitFor(() => {
      expect(lastToggle).toEqual({
        terms_accepted: true,
        telemetry_enabled: false,
        surface: "settings",
      });
    });
  });

  it("renders Coming Soon cards without URL editor and submits endpoint interest", async () => {
    let interestBody: unknown = null;
    const requested: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/studio/hub/air-presets") {
        return jsonResponse({
          active_preset_id: "byok",
          presets: [
            {
              id: "byok",
              label: "BYOK",
              tier: "byok",
              status: "available",
              allowed_data_tiers: ["public"],
              base_url: "",
              default_base_url: "",
              active: true,
              notes: "Direct keys",
              snippets: { base_url: "", env_export: "", opencode_provider: "" },
              agent_prompt: "",
            },
            {
              id: "samosa-air-hipaa-baa",
              label: "Samosa AI AIR — HIPAA / BAA Tier",
              tier: "hipaa-baa",
              status: "coming_soon",
              interest_tier: "hipaa_baa",
              interest_requested: requested.includes("hipaa_baa"),
              allowed_data_tiers: ["public", "deidentified", "restricted-phi"],
              base_url: "",
              default_base_url: "",
              active: false,
              notes: "Coming soon",
              snippets: { base_url: "", env_export: "", opencode_provider: "" },
              agent_prompt: "",
            },
          ],
          snippets: {},
          preferences: {
            active_model_preset: "byok",
            preset_base_urls: {},
            include_non_english_skills: false,
            default_domain_pack: "biomedical-engineering",
          },
        });
      }
      if (url === "/api/v1/studio/telemetry/interest" && init?.method === "POST") {
        interestBody = JSON.parse(String(init.body));
        requested.push("hipaa_baa");
        return jsonResponse({
          tier: "hipaa_baa",
          requested_air_tiers: ["hipaa_baa"],
          already_requested: false,
          telemetry_event_queued: true,
          telemetry_active: true,
        });
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />, ["/settings"]);
    fireEvent.click(await screen.findByTestId("preset-card-samosa-air-hipaa-baa"));

    expect(await screen.findByTestId("preset-coming-soon-panel")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Endpoint Base URL/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("request-interest-hipaa_baa"));
    await waitFor(() => {
      expect(interestBody).toEqual({ tier: "hipaa_baa" });
    });
  });
});
