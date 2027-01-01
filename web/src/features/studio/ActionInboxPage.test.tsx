import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ActionInboxPage from "./ActionInboxPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderInbox(initialUrl = "/inbox") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <QueryClientProvider client={client}>
        <ActionInboxPage />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("ActionInboxPage", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders open requests, fulfills secret & decision requests, and shows resume prompt", async () => {
    const inboxPayload = {
      counts: { open: 3, fulfilled: 1, dismissed: 0, blocking: 1 },
      pending_gates: [],
      open_paywall_items: [],
      open_template_items: [],
      requests: [
        {
          id: "req-ds",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "dataset_download",
          title: "Download PhysioNet Gait Data",
          reason: "Cloudflare CAPTCHA blocked automated fetch.",
          instructions: "Download gaitpdb zip from portal.",
          target_url: "https://physionet.org/content/gaitpdb/1.0.0/",
          expected_artifact: "gaitpdb.zip",
          destination_hint: "",
          privacy_tier: "public",
          priority: "blocking",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:00:00Z",
          updated_at: "2026-12-28T12:00:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-ds",
        },
        {
          id: "req-sec",
          project_id: null,
          project_slug: null,
          project_name: null,
          kind: "credential_or_secret",
          title: "Add Kaggle API Token",
          reason: "Remote MCP requires authentication.",
          instructions: "",
          target_url: "",
          expected_artifact: "kaggle_api_token",
          destination_hint: "",
          privacy_tier: "public",
          priority: "high",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:01:00Z",
          updated_at: "2026-12-28T12:01:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-sec",
        },
        {
          id: "req-dec",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "decision_or_input",
          title: "Choose primary CV split",
          reason: "Multiple valid choices exist.",
          instructions: "",
          target_url: "",
          expected_artifact: "",
          destination_hint: "",
          privacy_tier: "public",
          priority: "normal",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:02:00Z",
          updated_at: "2026-12-28T12:02:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-dec",
        },
        {
          id: "req-done",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "paper_or_pdf",
          title: "Paywalled Methods PDF",
          reason: "Journal paywall.",
          instructions: "",
          target_url: "",
          expected_artifact: "",
          destination_hint: "",
          privacy_tier: "public",
          priority: "normal",
          status: "fulfilled",
          requested_by: "lead-researcher",
          response_text: "Uploaded methods.pdf",
          response_artifact: "literature/pdfs/methods.pdf",
          response_meta: {},
          created_at: "2026-12-28T10:00:00Z",
          updated_at: "2026-12-28T11:00:00Z",
          resolved_at: "2026-12-28T11:00:00Z",
          action_url: "http://localhost:8790/inbox?id=req-done",
        },
      ],
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/v1/studio/projects")) {
        return jsonResponse({ projects: [{ id: "p1", slug: "study-a", name: "Study A" }] });
      }
      if (url.includes("/fulfill-secret") && init?.method === "POST") {
        return jsonResponse({ request: { id: "req-sec", status: "fulfilled" } });
      }
      if (url.includes("/respond") && init?.method === "POST") {
        return jsonResponse({ request: { id: "req-dec", status: "fulfilled" } });
      }
      if (url.startsWith("/api/v1/studio/human-requests")) {
        return jsonResponse(inboxPayload);
      }
      return jsonResponse({}, 404);
    });

    renderInbox("/inbox?id=req-ds");

    expect(await screen.findByText("Download PhysioNet Gait Data")).toBeInTheDocument();
    expect(screen.getByText(/Cloudflare CAPTCHA blocked/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Target Portal/i })).toHaveAttribute(
      "href",
      "https://physionet.org/content/gaitpdb/1.0.0/"
    );

    // Expand secret & decision accordion cards and fulfill them
    fireEvent.click(screen.getByRole("button", { name: "Expand Add Kaggle API Token" }));
    fireEvent.change(screen.getByLabelText("Secret value"), {
      target: { value: "tok_abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Encrypted to Vault/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("/req-sec/fulfill-secret"))
      ).toBe(true);
    });

    // Submit decision response
    fireEvent.click(screen.getByRole("button", { name: "Expand Choose primary CV split" }));
    fireEvent.change(screen.getByLabelText("Response or confirmation"), {
      target: { value: "Use Leave-One-Subject-Out CV." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit & Fulfill/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("/req-dec/respond"))
      ).toBe(true);
    });

    // Switch to Resolved tab and confirm Resume Prompt button
    fireEvent.click(screen.getByRole("button", { name: /Resolved \(1\)/i }));
    expect(await screen.findByText("Paywalled Methods PDF")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy Resume Prompt" })).toBeInTheDocument();
  });

  it("supports 1-click Done on tasks, manual/upload requests, and paywall items while guarding secrets/autonomy", async () => {
    const inboxPayload = {
      counts: {
        open: 4,
        fulfilled: 0,
        dismissed: 0,
        blocking: 1,
        open_human_tasks: 1,
        open_paywall: 1,
      },
      pending_gates: [],
      open_human_tasks: [
        {
          id: "tk-1",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          title: "Verify IRB Consent Form",
          description: "",
          owner: "human",
          phase: "init",
          status: "pending",
          updated_at: "2026-12-28T12:00:00Z",
        },
      ],
      open_paywall_items: [
        {
          id: "pw-1",
          title: "Gated Methods Paper",
          doi: "10.1000/gated",
          publisher_url: "https://doi.org/10.1000/gated",
          project_slug: "study-a",
          project_name: "Study A",
        },
      ],
      open_template_items: [],
      requests: [
        {
          id: "req-manual",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "manual_action",
          title: "Confirm lab freezer label",
          reason: "Physical check required.",
          instructions: "",
          target_url: "",
          expected_artifact: "",
          destination_hint: "",
          privacy_tier: "public",
          priority: "normal",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:00:00Z",
          updated_at: "2026-12-28T12:00:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-manual",
        },
        {
          id: "req-ds",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "dataset_download",
          title: "Download Cohort Archive",
          reason: "DUA portal.",
          instructions: "",
          target_url: "",
          expected_artifact: "cohort.zip",
          destination_hint: "",
          privacy_tier: "public",
          priority: "high",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:01:00Z",
          updated_at: "2026-12-28T12:01:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-ds",
        },
        {
          id: "req-secret",
          project_id: null,
          project_slug: null,
          project_name: null,
          kind: "credential_or_secret",
          title: "Add Secret Key",
          reason: "Auth required.",
          instructions: "",
          target_url: "",
          expected_artifact: "my_api_key",
          destination_hint: "",
          privacy_tier: "public",
          priority: "high",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:02:00Z",
          updated_at: "2026-12-28T12:02:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-secret",
        },
        {
          id: "req-auto",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "gate_autonomy_grant",
          title: "Grant Autonomy G1-G3",
          reason: "User asked to proceed autonomously.",
          instructions: "",
          target_url: "",
          expected_artifact: "G1,G2,G3",
          destination_hint: "",
          privacy_tier: "public",
          priority: "blocking",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:03:00Z",
          updated_at: "2026-12-28T12:03:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-auto",
        },
        {
          id: "req-dec",
          project_id: "p1",
          project_slug: "study-a",
          project_name: "Study A",
          kind: "decision_or_input",
          title: "Choose stratification variable",
          reason: "Requires explicit choice.",
          instructions: "",
          target_url: "",
          expected_artifact: "",
          destination_hint: "",
          privacy_tier: "public",
          priority: "normal",
          status: "open",
          requested_by: "lead-researcher",
          response_text: "",
          response_artifact: "",
          response_meta: {},
          created_at: "2026-12-28T12:04:00Z",
          updated_at: "2026-12-28T12:04:00Z",
          resolved_at: null,
          action_url: "http://localhost:8790/inbox?id=req-dec",
        },
      ],
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/v1/studio/projects/study-a/paywall-queue/pw-1") && init?.method === "PATCH") {
        return jsonResponse({ updated_count: 1 });
      }
      if (url.startsWith("/api/v1/studio/projects")) {
        return jsonResponse({ projects: [{ id: "p1", slug: "study-a", name: "Study A" }] });
      }
      if (url.startsWith("/api/v1/studio/tasks/tk-1") && init?.method === "PATCH") {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/respond") && init?.method === "POST") {
        return jsonResponse({ request: { status: "fulfilled" } });
      }
      if (url.startsWith("/api/v1/studio/human-requests")) {
        return jsonResponse(inboxPayload);
      }
      return jsonResponse({}, 404);
    });

    renderInbox("/inbox");

    // 1-click Done on My Turn task
    fireEvent.click(await screen.findByRole("button", { name: 'Mark "Verify IRB Consent Form" done' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u, init]) => String(u).includes("/tasks/tk-1") && init?.method === "PATCH")
      ).toBe(true);
    });

    // 1-click Done on Inbox paywall row
    fireEvent.click(screen.getByRole("button", { name: 'Mark paywall item "Gated Methods Paper" done' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) => String(u).includes("/paywall-queue/pw-1") && init?.method === "PATCH"
        )
      ).toBe(true);
    });

    // Expand all request cards so we can verify exactly which kinds expose Mark Done
    for (const label of [
      "Expand Confirm lab freezer label",
      "Expand Download Cohort Archive",
      "Expand Add Secret Key",
      "Expand Grant Autonomy G1-G3",
      "Expand Choose stratification variable",
    ]) {
      const btn = screen.queryByRole("button", { name: label });
      if (btn) fireEvent.click(btn);
    }

    // Exactly 2 Mark Done buttons exist: manual_action & dataset_download (NOT secret, autonomy grant, or decision!)
    const markDoneButtons = screen.getAllByRole("button", { name: /^Mark Done$/i });
    expect(markDoneButtons).toHaveLength(2);
    fireEvent.click(markDoneButtons[0]);
    fireEvent.click(markDoneButtons[1]);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("/req-manual/respond"))
      ).toBe(true);
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("/req-ds/respond"))
      ).toBe(true);
    });
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/req-secret/respond"))).toBe(false);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/req-auto/respond"))).toBe(false);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/req-dec/respond"))).toBe(false);
  });
});
