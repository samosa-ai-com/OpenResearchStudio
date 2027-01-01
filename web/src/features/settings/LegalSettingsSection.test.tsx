import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "./index";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderWithQuery(ui: React.ReactElement, initialEntries = ["/settings?tab=legal"]) {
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

const SAMPLE_BUNDLE = {
  policy_version: 1,
  effective_date: "2027-01-01",
  effective_date_display: "1 January 2027",
  publisher: "Samosa AI Private Limited",
  registered_office: "Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India",
  contact_email: "contact@samosa-ai.com",
  website: "https://samosa-ai.com",
  license: "AGPL-3.0-or-later",
  terms_accepted: true,
  accepted_version: 1,
  accepted_at: "2027-01-01T10:30:00Z",
  documents: [
    {
      id: "terms",
      title: "Terms of Service",
      short_title: "Terms",
      summary: "Eligibility and liability cap.",
      last_updated: "2027-01-01",
      content: "## Terms\n\nTotal aggregate liability is capped at USD $100.",
    },
    {
      id: "disclaimer",
      title: "Research Integrity & AI Disclaimer",
      short_title: "Research Disclaimer",
      summary: "AI hallucinations and IRB/HIPAA notice.",
      last_updated: "2027-01-01",
      content: "## Disclaimer\n\nNot a Business Associate Agreement (BAA).",
    },
    {
      id: "privacy",
      title: "Privacy & Data Retention Policy",
      short_title: "Privacy Policy",
      summary: "GDPR, CCPA, and DPDP rights.",
      last_updated: "2027-01-01",
      content: "## Privacy\n\nWe do NOT sell personal information.",
    },
    {
      id: "notices",
      title: "Open-Source & Third-Party Notices",
      short_title: "Notices",
      summary: "AGPL-3.0 and MIT bundled skills.",
      last_updated: "2027-01-01",
      content: "## Notices\n\nGNU Affero General Public License v3.0.",
    },
  ],
};

describe("LegalSettingsSection", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders publisher metadata, acceptance badge, and switches across all 4 legal docs", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/studio/legal") return jsonResponse(SAMPLE_BUNDLE);
      return jsonResponse({}, 404);
    });

    renderWithQuery(<SettingsPage />, ["/settings?tab=legal"]);
    expect(await screen.findByTestId("legal-settings-section")).toBeInTheDocument();
    expect(screen.getByText("Samosa AI Private Limited")).toBeInTheDocument();
    expect(screen.getByTestId("legal-acceptance-badge")).toHaveTextContent(/Accepted · v1/i);
    expect(screen.getByTestId("legal-doc-content-terms")).toHaveTextContent(/USD \$100/i);

    fireEvent.click(screen.getByTestId("legal-doc-tab-disclaimer"));
    expect(await screen.findByTestId("legal-doc-content-disclaimer")).toHaveTextContent(
      /Business Associate Agreement/i
    );

    fireEvent.click(screen.getByTestId("legal-doc-tab-privacy"));
    expect(await screen.findByTestId("legal-doc-content-privacy")).toHaveTextContent(
      /do NOT sell personal information/i
    );

    fireEvent.click(screen.getByTestId("legal-doc-tab-notices"));
    expect(await screen.findByTestId("legal-doc-content-notices")).toHaveTextContent(
      /GNU Affero General Public License/i
    );
  });

  it("shows a recoverable error state when /api/v1/studio/legal fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({ error: { code: "INTERNAL_ERROR", message: "Legal docs unavailable" } }, 500)
    );

    renderWithQuery(<SettingsPage />, ["/settings?tab=legal"]);
    expect(await screen.findByText(/Could not load legal documents/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
