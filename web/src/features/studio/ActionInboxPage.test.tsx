import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ActionInboxPage from "./ActionInboxPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}

function renderInbox(initialUrl = "/inbox") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <QueryClientProvider client={client}>
        <ActionInboxPage />
        <Address />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

const inboxPayload = {
  open_pivots: [
    {
      id: "pv-1",
      project_id: "p1",
      project_slug: "study-a",
      project_name: "Study A",
      revision_type: "pivot",
      impact_class: "Class B",
      title: "Add a second baseline",
      rationale: "",
      options: [{ label: "Add it" }],
      created_at: "2026-12-28T12:00:00Z",
    },
  ],
  counts: { open: 3, fulfilled: 1, dismissed: 0, blocking: 1 },
  pending_gates: [
    {
      gate_key: "gate_3_analysis_lock",
      status: "pending",
      title: "Gate 3",
      summary: "Ready to lock.",
      project_slug: "study-a",
      project_name: "Study A",
    },
  ],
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

/** A server that remembers what was answered. */
function serveInbox(change?: (state: typeof inboxPayload) => void) {
  const state = structuredClone(inboxPayload);
  change?.(state);
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/v1/studio/projects")) {
      return jsonResponse({
        projects: [
          { id: "p1", slug: "study-a", name: "Study A" },
          { id: "p2", slug: "study-b", name: "Study B" },
        ],
      });
    }
    const answered = /\/human-requests\/([^/]+)\//.exec(url);
    if (answered && init?.method === "POST") {
      for (const req of state.requests) if (req.id === answered[1]) req.status = "fulfilled";
      return jsonResponse({ request: { id: answered[1], status: "fulfilled" } });
    }
    if (url.includes("project_id=study-b")) {
      return jsonResponse({ ...state, requests: [], pending_gates: [], open_pivots: [] });
    }
    if (url.startsWith("/api/v1/studio/human-requests")) return jsonResponse(state);
    return jsonResponse({}, 404);
  });
}

const row = (name: RegExp) =>
  within(screen.getByRole("navigation", { name: "Waiting for you" })).getByRole("link", { name });
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });

describe("ActionInboxPage", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("answers requests one after the other and lists them as resolved", async () => {
    const fetchMock = serveInbox();
    renderInbox("/inbox?id=req-ds");

    await heading("Download PhysioNet Gait Data");
    expect(screen.getByText(/Cloudflare CAPTCHA blocked/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open physionet.org" })).toHaveAttribute(
      "href",
      "https://physionet.org/content/gaitpdb/1.0.0/"
    );

    fireEvent.click(row(/Add Kaggle API Token/));
    expect(await heading("Add Kaggle API Token")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Key or password"), { target: { value: "tok_abc123" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to vault" }));

    // The next item opens by itself, and focus goes with it.
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Choose primary CV split" })).toHaveFocus()
    );
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/req-sec/fulfill-secret"))).toBe(
      true
    );
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /Add Kaggle API Token/ })).toBeNull()
    );

    fireEvent.change(screen.getByLabelText("Your answer"), {
      target: { value: "Use Leave-One-Subject-Out CV." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await heading("Add a second baseline");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/req-dec/respond"))).toBe(true);

    fireEvent.click(await screen.findByRole("button", { name: "Done (3)" }));
    expect(await screen.findByText("Paywalled Methods PDF")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Tell your agent" })).toHaveLength(3);
  });

  it("puts what holds up work first and opens the first item", async () => {
    serveInbox();
    renderInbox();
    await heading("Download PhysioNet Gait Data");
    const nav = screen.getByRole("navigation", { name: "Waiting for you" });
    expect(within(nav).getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Holding up work (2)",
      "When you have time (3)",
    ]);
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/inbox?id=req-ds",
      "/inbox?id=gate%3Astudy-a%3Agate_3_analysis_lock",
      "/inbox?id=req-sec",
      "/inbox?id=req-dec",
      "/inbox?id=pivot%3Apv-1",
    ]);
    expect(row(/Download PhysioNet/)).toHaveAttribute("aria-current", "true");
  });

  it("keeps an unfinished answer while another item is open", async () => {
    serveInbox();
    renderInbox("/inbox?id=req-dec");
    fireEvent.change(await screen.findByLabelText("Your answer"), {
      target: { value: "Half an ans" },
    });
    fireEvent.click(row(/Add Kaggle API Token/));
    expect(await screen.findByLabelText("Key or password")).toBeVisible();
    expect(screen.getByLabelText("Your answer")).not.toBeVisible();
    fireEvent.click(row(/Choose primary CV split/));
    expect(screen.getByLabelText("Your answer")).toBeVisible();
    expect(screen.getByLabelText("Your answer")).toHaveValue("Half an ans");
  });

  it("narrows the list from ?tab= and from the filter", async () => {
    serveInbox();
    renderInbox("/inbox?tab=pivots");
    await heading("Add a second baseline");
    expect(screen.queryByRole("link", { name: /Choose primary CV split/ })).toBeNull();
    const filter = screen.getByLabelText("Filter by kind");
    expect(filter).toHaveValue("pivots");
    fireEvent.change(filter, { target: { value: "gates" } });
    expect(screen.getByTestId("address")).toHaveTextContent("/inbox?tab=gates");
    expect(row(/Gate 3/)).toHaveAttribute("aria-current", "true");
    cleanup();

    // A link can still ask for a kind that has nothing waiting.
    renderInbox("/inbox?tab=alerts");
    expect(await screen.findByLabelText("Filter by kind")).toHaveValue("alerts");
    fireEvent.click(await screen.findByRole("link", { name: "Show all kinds" }));
    expect(row(/Choose primary CV split/)).toBeInTheDocument();
  });

  it("leads a link to an answered request to the answer, and says when an item is gone", async () => {
    serveInbox();
    renderInbox("/inbox?id=req-done");
    expect(await screen.findByText("Uploaded methods.pdf")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Done/ })).toHaveAttribute("aria-pressed", "true");
    cleanup();

    renderInbox("/inbox?id=no-such-item");
    expect(await screen.findByText(/no longer waiting for you/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Open the next item" }));
    await heading("Download PhysioNet Gait Data");
  });

  it("does not call the inbox clear when only the chosen project has nothing", async () => {
    serveInbox();
    renderInbox("/inbox?project=study-a");
    await heading("Download PhysioNet Gait Data");
    fireEvent.change(screen.getByLabelText("Filter by project"), { target: { value: "study-b" } });
    await heading("Nothing is waiting in this project");
    expect(screen.queryByText("Nothing is waiting for you")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all projects" }));
    await heading("Download PhysioNet Gait Data");
  });

  it("opens for one project when a link asks for it", async () => {
    serveInbox();
    renderInbox("/inbox?project=study-b");
    await heading("Nothing is waiting in this project");
    expect(screen.getByLabelText("Filter by project")).toHaveValue("study-b");
    fireEvent.click(screen.getByRole("button", { name: "Show all projects" }));
    await heading("Download PhysioNet Gait Data");
    expect(screen.getByTestId("address")).toHaveTextContent(/^\/inbox$/);
  });

  it("goes back to the row it came from", async () => {
    serveInbox();
    renderInbox("/inbox?id=req-dec");
    await heading("Choose primary CV split");
    fireEvent.click(screen.getByRole("link", { name: "All items" }));
    expect(screen.getByTestId("address")).toHaveTextContent(/^\/inbox$/);
    expect(row(/Choose primary CV split/)).toHaveFocus();
  });

  it("leaves out filters while the list is short", async () => {
    serveInbox();
    renderInbox();
    await heading("Download PhysioNet Gait Data");
    expect(screen.queryByLabelText("Filter by kind")).toBeNull();
    expect(screen.queryByLabelText("Filter by project")).toBeNull();
    expect(screen.getByRole("button", { name: "Waiting (5)" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("offers only the kinds that there are", async () => {
    serveInbox();
    renderInbox("/inbox?tab=pivots");
    await heading("Add a second baseline");
    const options = within(screen.getByLabelText("Filter by kind")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "All kinds",
      "Requests (3)",
      "Gates (1)",
      "Changes to the study (1)",
    ]);
  });

  it("sends files with the kind of data and the note, and keeps the rest folded", async () => {
    const fetchMock = serveInbox();
    renderInbox("/inbox?id=req-ds");
    await heading("Download PhysioNet Gait Data");
    expect(screen.getByText("gaitpdb.zip")).toBeVisible();

    const kindOfData = screen.getByLabelText("Kind of data");
    expect(kindOfData).toHaveValue("public");
    expect(within(kindOfData).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Public",
      "De-identified",
      "Patient data",
    ]);
    fireEvent.change(kindOfData, { target: { value: "restricted-phi" } });
    const note = screen.getByLabelText("Note for the agent");
    expect(note.closest("details")).not.toHaveAttribute("open");
    fireEvent.change(note, { target: { value: "Version 1.0.0" } });

    expect(screen.getByRole("button", { name: "Choose files" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Already on this computer" })).toBeEnabled();
    fireEvent.change(screen.getByTestId("request-files"), {
      target: { files: [new File(["a"], "a.csv"), new File(["b"], "b.csv")] },
    });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes("fulfill-upload"))).toBe(true)
    );
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).includes("fulfill-upload"))!;
    const sent = init!.body as FormData;
    expect(sent.getAll("files")).toHaveLength(2);
    expect(sent.get("privacy_tier")).toBe("restricted-phi");
    expect(sent.get("note")).toBe("Version 1.0.0");
  });

  it("skips a request with or without a reason", async () => {
    const fetchMock = serveInbox();
    renderInbox("/inbox?id=req-dec");
    await heading("Choose primary CV split");
    fireEvent.click(screen.getByRole("button", { name: "Skip this request" }));
    expect(screen.getByLabelText("Reason for skipping")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Skip it" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/req-dec/respond"))).toBe(true)
    );
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).includes("/req-dec/respond"))!;
    expect(JSON.parse(String(init!.body))).toEqual({
      status: "dismissed",
      response_text: "Dismissed by human",
    });
  });

  it("says what approving a change to the study does", async () => {
    serveInbox();
    renderInbox("/inbox?id=pivot:pv-1");
    await heading("Add a second baseline");
    expect(screen.getByText("Medium change")).toBeInTheDocument();
    expect(screen.getByText("Approving it reopens Gate 2.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it("sends what was typed along with the files", async () => {
    const fetchMock = serveInbox((state) => {
      state.requests[2].kind = "manual_action";
    });
    renderInbox("/inbox?id=req-dec");
    await heading("Choose primary CV split");
    fireEvent.change(screen.getByLabelText("What you did"), { target: { value: "Signed it" } });
    fireEvent.change(screen.getByTestId("request-files"), {
      target: { files: [new File(["a"], "signed.pdf")] },
    });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes("fulfill-upload"))).toBe(true)
    );
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).includes("fulfill-upload"))!;
    expect((init!.body as FormData).get("note")).toBe("Signed it");
  });

  it("shortens a long answer and lets you read all of it", async () => {
    serveInbox((state) => {
      state.requests[3].response_text = "Use the split by participant. ".repeat(12).trim();
    });
    renderInbox("/inbox?id=req-done");
    fireEvent.click(await screen.findByRole("button", { name: "Show all of it" }));
    expect(screen.getByText(/^Use the split/)).not.toHaveClass("line-clamp-2");
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it.each([
    ["gate_1_direction,gate_2_data_prereg", /asks to pass Gate 1 and Gate 2 without waiting/, true],
    ["gate_1_direction,gate_5_presubmission", /does not name gates that an agent may pass/, false],
    ["", /does not name gates that an agent may pass/, false],
  ])("offers to hand over exactly the gates asked for: %s", async (gates, text, offered) => {
    serveInbox((state) => {
      state.requests[2].kind = "gate_autonomy_grant";
      state.requests[2].expected_artifact = gates;
    });
    renderInbox("/inbox?id=req-dec");
    await heading("Choose primary CV split");
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "Let agents pass these gates" })).toHaveLength(
      offered ? 1 : 0
    );
    expect(screen.queryByText(/answer in the chat/)).toBeNull();
  });

  it("speaks plainly", async () => {
    serveInbox();
    renderInbox("/inbox?id=req-ds");
    await heading("Download PhysioNet Gait Data");
    expect(document.body.textContent).not.toMatch(
      /human-in-the-loop|fulfill|zero-copy|privacy tier|restricted-phi|target portal|workstation|lead-researcher/i
    );
  });
});
