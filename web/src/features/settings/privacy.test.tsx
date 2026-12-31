import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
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

  it("shows first-run dialog with telemetry checked by default and submits unchecked when opted out", async () => {
    let postedBody: unknown = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/studio/telemetry/status") {
        return jsonResponse(makeTelemetryStatus({ terms_accepted: false }));
      }
      if (url === "/api/v1/studio/telemetry/consent" && init?.method === "POST") {
        postedBody = JSON.parse(String(init.body));
        return jsonResponse(makeTelemetryStatus({ terms_accepted: true, telemetry_enabled: false }));
      }
      return jsonResponse({}, 404);
    });

    renderWithQuery(<FirstRunPrivacyDialog enabled />);
    expect(await screen.findByTestId("first-run-privacy-dialog")).toBeInTheDocument();

    const checkbox = screen.getByRole("checkbox");
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/Zero research data/i)).toBeInTheDocument();

    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();

    fireEvent.click(screen.getByTestId("first-run-accept-btn"));
    await waitFor(() => {
      expect(postedBody).toEqual({
        terms_accepted: true,
        telemetry_enabled: false,
        surface: "first_run",
      });
    });
  });

  function openPrivacy(over: Partial<TelemetryStatusResponse>) {
    const posted: Array<{ url: string; body: unknown }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const status = makeTelemetryStatus({ terms_accepted: true, effective_active: true, ...over });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posted.push({ url, body });
        return jsonResponse({ ...status, telemetry_enabled: Boolean(body.telemetry_enabled) });
      }
      return url === "/api/v1/studio/telemetry/status" ? jsonResponse(status) : jsonResponse({}, 404);
    });
    renderWithQuery(
      <>
        <SettingsPage />
        <AskViewport />
      </>,
      ["/settings?tab=privacy"]
    );
    return posted;
  }

  it("says in one line what is never sent, and keeps the details one press away", async () => {
    const posted = openPrivacy({});
    const share = await screen.findByRole("checkbox", { name: "Share anonymous usage data" });
    expect(share).toBeChecked();
    expect(screen.getByText("It helps to find crashes and to decide what to build next.")).toBeInTheDocument();
    expect(screen.getByText(/^Never sent: your projects, files, data, papers, prompts, keys or names/)).toBeInTheDocument();
    for (const title of ["What is sent", "What was sent so far", "Every event and value"]) {
      expect(screen.getByText(title, { selector: "summary, summary *" }).closest("details")).not.toHaveAttribute("open");
    }
    expect(screen.getByTestId("privacy-recent-payloads")).toHaveTextContent("app_start");
    expect(screen.getByText("(1 event)")).toBeInTheDocument();

    fireEvent.click(share);
    await waitFor(() => expect(share).not.toBeChecked());
    expect(posted[0].body).toEqual({ terms_accepted: true, telemetry_enabled: false, surface: "settings" });
    expect(screen.getByText("Nothing is collected or sent.")).toBeInTheDocument();
  });

  it.each([
    [{ env_disabled: true, env_disabled_reason: "DO_NOT_TRACK", telemetry_enabled: false }, "Switched off on this computer by DO_NOT_TRACK."],
    [{ configured_in_build: false }, "This version cannot send anything, whatever you choose here."],
    [{ server_paused: true, effective_active: false }, "Nothing is sent right now: the receiving side has paused it."],
    [{ effective_active: false }, "Nothing is sent yet."],
  ])("tells the truth when nothing leaves the computer: %o", async (over, text) => {
    openPrivacy(over);
    expect(await screen.findByText(text)).toBeInTheDocument();
    const share = screen.getByRole("checkbox", { name: "Share anonymous usage data" });
    if ("env_disabled" in over) expect(share).toBeDisabled();
    else expect(share).toBeEnabled();
  });

  it("asks before it forgets the anonymous ID", async () => {
    const posted = openPrivacy({ install_id_preview: "abcd1234..." });
    expect(await screen.findByText("abcd1234...")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forget this ID" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("The list of what was sent is emptied too.");
    expect(posted).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Forget it" }));
    await waitFor(() => expect(posted.map((p) => p.url)).toEqual(["/api/v1/studio/telemetry/reset"]));
  });

  it("keeps planned endpoints apart from the choice and counts who wants them", async () => {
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
    expect(await screen.findByRole("radio", { name: "Your own key" })).toBeChecked();
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    fireEvent.click(screen.getByText("Planned", { selector: "summary, summary *" }));
    const row = screen.getByText("Samosa AI with a HIPAA contract").closest("li")!;
    expect(row).toHaveTextContent("For all data, also patient data.");
    fireEvent.click(within(row).getByRole("button", { name: "I want this" }));
    await waitFor(() => expect(interestBody).toEqual({ tier: "hipaa_baa" }));
    expect(await within(row).findByText("You asked for this")).toBeInTheDocument();
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  });
});
