import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as addresses from "@/components/snippets/addresses";
import * as clipboardLib from "@/lib/clipboard";
import { sseStore } from "@/lib/sse";
import SetupPage from "./index";

vi.mock("@/components/snippets/addresses", async (original) => {
  const real = await original<typeof import("@/components/snippets/addresses")>();
  return { ...real, isThisComputer: vi.fn(real.isThisComputer) };
});

class FakeSource {
  static last: FakeSource | undefined;
  readonly listeners = new Map<string, (event: MessageEvent) => void>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSource.last = this;
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(name, listener);
  }
  close() {}
}

const AUTH = {
  auth_mode: "loopback_unlocked",
  authenticated: true,
  lan_mode_enabled: false,
  password_set: false,
  password_updated_at: null,
  setup_completed: false,
};

const SETTINGS = {
  allowed_hosts: [],
  allowed_origins: [],
  bind_host: "127.0.0.1",
  bind_port: 8790,
  lan_mode_enabled: false,
  network_info: {
    candidate_urls: [
      { kind: "loopback", label: "Localhost", url: "http://127.0.0.1:8790" },
      { kind: "lan_ip", label: "LAN IPv4", url: "http://192.168.1.42:8790" },
    ],
    effective_scheme: "http",
    password_set: false,
    restart_required: false,
  },
  setup_completed: false,
  tls_enabled: false,
};

const PACKS = {
  domain_packs: [
    { id: "mathematics", group: "math_computing", label: "Mathematics", description: "Proofs." },
    { id: "biology-and-life-sciences", group: "health_life", label: "Biology", description: "Cells." },
  ],
  enabled_domain_packs: ["mathematics"],
};

const AGENTS = {
  items: [
    { id: "a-review", slug: "reviewer", display_name: "Reviewer", machine_slug: "local", last_seen_at: null },
    { id: "a-lead", slug: "lead-researcher", display_name: "Lead Researcher", machine_slug: "local", last_seen_at: null },
  ],
  total: 2,
};

const SNIPPETS = {
  agent_id: "a-lead",
  agent_display_name: "Lead Researcher",
  base_url: "http://127.0.0.1:8790",
  endpoint_url: "http://127.0.0.1:8790/mcp",
  candidate_base_urls: [{ kind: "loopback", label: "Localhost", url: "http://127.0.0.1:8790" }],
  route_style: "unified",
  token_placeholder: "<TOKEN>",
  snippets: [],
};

const ok = (name: string, message: string) => ({ name, status: "ok", message, details: {} });
const DOCTOR = {
  version: "0.23.0",
  platform: "linux",
  status: "warn",
  checks: [
    ok("python", "Python 3.12.8"),
    ok("git", "git version 2.43.0"),
    { name: "research_tools", status: "warn", message: "Optional tools not found: pandoc", details: {} },
  ],
  research_tools: [
    { tool: "pdftotext", label: "pdftotext", installed: true, path: "/usr/bin/pdftotext", needed_for: "reading PDFs", install_command: "sudo apt install poppler-utils" },
    { tool: "pandoc", label: "pandoc", installed: false, path: null, needed_for: "exporting manuscripts to Word", install_command: "sudo apt install pandoc" },
  ],
};

const preset = (id: string, display_name: string, more: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  display_name,
  description: `${display_name} does something.`,
  category: "literature",
  essential: true,
  requires_api_key: false,
  needs_path_config: false,
  tags: [],
  docs_url: null,
  installed: false,
  runtime_ready: true,
  runtime_detail: "Ready",
  ...more,
});
const PRESETS = {
  presets: [
    preset("arxiv", "arXiv"),
    preset("duckdb", "DuckDB"),
    preset("fetch", "Fetch", { installed: true }),
    preset("kaggle", "Kaggle", { essential: false }),
  ],
  total: 4,
};

type Reply = unknown | ((body: unknown) => unknown);
let replies: Record<string, Reply>;
let sent: Array<{ call: string; body: unknown }>;

/** Everything that was sent to one address, for example sent to "PUT /api/v1/studio/preferences". */
const bodies = (call: string) => sent.filter((s) => s.call === call).map((s) => s.body);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (message: string, status = 400) => () => json({ error: { code: "NO", message } }, status);

beforeEach(() => {
  sent = [];
  replies = {
    "GET /api/v1/auth/status": AUTH,
    "GET /api/v1/settings": SETTINGS,
    "PATCH /api/v1/settings": (body: unknown) => ({ ...SETTINGS, ...(body as object) }),
    "GET /api/v1/studio/domain-packs": PACKS,
    "PUT /api/v1/studio/preferences": { preferences: {} },
    "GET /api/v1/agents": AGENTS,
    "GET /api/v1/agents/a-lead/snippets": SNIPPETS,
    "GET /api/v1/studio/doctor": DOCTOR,
    "GET /api/v1/studio/mcp-presets": PRESETS,
    "POST /api/v1/studio/mcp-presets/install-essentials": { total: 2 },
    "POST /api/v1/auth/password": { password_set: true },
    "POST /api/v1/studio/telemetry/setup-step": {},
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = `${init?.method ?? "GET"} ${String(input).split("?")[0]}`;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      sent.push({ call, body });
      if (!(call in replies)) return json({ error: { code: "NOT_FOUND", message: call } }, 404);
      const reply = replies[call];
      const result = typeof reply === "function" ? reply(body) : reply;
      return result instanceof Response ? result : json(result);
    })
  );
  vi.stubGlobal("EventSource", FakeSource);
});

afterEach(() => {
  cleanup();
  sseStore.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/setup"]}>
        <Routes>
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/" element={<p>The projects page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });
const steps = () => within(screen.getByRole("navigation", { name: "Setup steps" }));
const goTo = async (step: string) => {
  open();
  await heading("What do you work on?");
  fireEvent.click(steps().getByRole("button", { name: step }));
};

describe("the frame", () => {
  it("shows four steps and a way out", async () => {
    open();
    await heading("What do you work on?");
    expect(screen.getByRole("heading", { level: 1, name: "Setup Wizard" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(steps().getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Research fields",
      "Your agent",
      "This computer",
      "Network & tools",
    ]);
    expect(steps().getByRole("button", { name: "Research fields" })).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("link", { name: "Back to Projects" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
  });

  it("puts the keyboard at the start of the next step, and goes back", async () => {
    await goTo("This computer");
    const title = await heading("Is this computer ready?");
    await waitFor(() => expect(title).toHaveFocus());
    press("Back");
    await waitFor(async () => expect(await heading("Connect your agent")).toHaveFocus());
  });

  it("says what went wrong and tries again", async () => {
    replies["GET /api/v1/settings"] = refuse("The database is busy", 503);
    open();
    expect(await screen.findByText(/The database is busy/)).toBeInTheDocument();
    expect(steps().getByRole("button", { name: "Your agent" })).toBeDisabled();
    replies["GET /api/v1/settings"] = SETTINGS;
    press("Retry");
    await heading("What do you work on?");
  });

  it("goes through all steps to the projects", async () => {
    open();
    await heading("What do you work on?");
    await screen.findByRole("checkbox", { name: "Mathematics" });
    press("Continue");
    await heading("Connect your agent");
    press("Continue");
    await heading("Is this computer ready?");
    press("Continue");
    await heading("Who can open the studio?");
    press("Finish");
    expect(await screen.findByText("The projects page")).toBeInTheDocument();
    expect(bodies("PATCH /api/v1/settings")).toEqual([{ setup_completed: true }]);
    expect(bodies("POST /api/v1/studio/telemetry/setup-step")).toEqual([
      { step: "fields", action: "completed" },
      { step: "connect_agent", action: "completed" },
      { step: "readiness", action: "completed" },
      { step: "network", action: "completed" },
      { step: "complete", action: "completed" },
    ]);
  });
});

describe("research fields", () => {
  it("saves what was chosen", async () => {
    open();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Biology" }));
    press("Continue");
    await heading("Connect your agent");
    expect(bodies("PUT /api/v1/studio/preferences")).toEqual([
      {
        enabled_domain_packs: ["mathematics", "biology-and-life-sciences"],
        fields_onboarding_completed: true,
      },
    ]);
  });

  it("changes nothing when the fields could not be loaded", async () => {
    replies["GET /api/v1/studio/domain-packs"] = refuse("No answer", 500);
    open();
    expect(await screen.findByText(/Could not load the research fields/)).toBeInTheDocument();
    press("Continue");
    await heading("Connect your agent");
    expect(bodies("PUT /api/v1/studio/preferences")).toEqual([]);
  });

  it("stays when the choice was not saved", async () => {
    replies["PUT /api/v1/studio/preferences"] = refuse("The disk is full", 500);
    open();
    await screen.findByRole("checkbox", { name: "Mathematics" });
    press("Continue");
    expect(await screen.findByRole("alert")).toHaveTextContent("The disk is full");
    expect(await heading("What do you work on?")).toBeInTheDocument();
  });
});

describe("your agent", () => {
  it("gives one command for the chosen agent", async () => {
    const copy = vi.spyOn(clipboardLib, "copyToClipboard").mockResolvedValue({ ok: true } as never);
    await goTo("Your agent");
    await heading("Connect your agent");
    expect(screen.getByText("ors setup-agent claude-code --verify")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Which agent do you use?"), { target: { value: "codex" } });
    expect(screen.getByText("ors setup-agent codex --verify")).toBeInTheDocument();
    press("Copy command");
    expect(copy).toHaveBeenCalledWith("ors setup-agent codex --verify", expect.anything());
  });

  it("says when the agent is there", async () => {
    await goTo("Your agent");
    await heading("Connect your agent");
    expect(screen.getByText("Waiting for your agent...")).toBeInTheDocument();
    act(() =>
      FakeSource.last?.listeners.get("client.connected")?.(
        new MessageEvent("client.connected", {
          data: JSON.stringify({ agent_id: "a-lead", client_name: "Codex" }),
        })
      )
    );
    expect(screen.getAllByText("Connected: Codex")[0]).toBeInTheDocument();
    expect(screen.queryByText("Waiting for your agent...")).not.toBeInTheDocument();
  });

  it("knows an agent that connected earlier", async () => {
    replies["GET /api/v1/agents"] = {
      items: [{ ...AGENTS.items[1], last_seen_at: "2026-12-30T00:00:00Z" }],
      total: 1,
    };
    await goTo("Your agent");
    expect(await screen.findByText("An agent is connected")).toBeInTheDocument();
  });

  it("offers the way without a terminal in a fold, for the main role", async () => {
    await goTo("Your agent");
    const fold = await screen.findByText("Without a terminal");
    expect(fold.closest("details")).not.toHaveAttribute("open");
    expect(await screen.findByText("Create a token")).toBeInTheDocument();
    expect(sent.some((s) => s.call === "GET /api/v1/agents/a-lead/snippets")).toBe(true);
  });

  it("shows only that way when the page is open on another computer", async () => {
    vi.mocked(addresses.isThisComputer).mockReturnValue(false);
    await goTo("Your agent");
    expect(await screen.findByText("Create a token")).toBeInTheDocument();
    expect(screen.queryByText("Without a terminal")).not.toBeInTheDocument();
    expect(screen.queryByText(/ors setup-agent/)).not.toBeInTheDocument();
  });
});

describe("this computer", () => {
  it("says in one line that it is ready, and lists only the missing tools", async () => {
    await goTo("This computer");
    expect(await screen.findByText("Everything the studio needs is here.")).toBeInTheDocument();
    const tools = within(screen.getByRole("list", { name: "Tools you can add" }));
    expect(tools.getAllByRole("listitem")).toHaveLength(1);
    expect(tools.getByText("pandoc")).toBeInTheDocument();
    expect(tools.getByText("For exporting manuscripts to Word.")).toBeInTheDocument();
    expect(tools.getByText("sudo apt install pandoc")).toBeInTheDocument();
    expect(tools.getByRole("button", { name: "Copy the command for pandoc" })).toBeInTheDocument();
    expect(screen.getByTestId("ask-agent-install-tools")).toHaveTextContent("Ask your agent to install them");
    expect(screen.getByText("What was checked").closest("details")).not.toHaveAttribute("open");
  });

  it("shows what does not work, and checks again", async () => {
    replies["GET /api/v1/studio/doctor"] = {
      ...DOCTOR,
      checks: [
        { name: "database", status: "fail", message: "The database cannot be read", details: {} },
        { name: "uv", status: "warn", message: "uv was not found", details: {} },
        ok("git", "git version 2.43.0"),
      ],
      research_tools: [DOCTOR.research_tools[0]],
    };
    await goTo("This computer");
    const problems = within(await screen.findByRole("list", { name: "Problems" }));
    expect(problems.getAllByRole("listitem")).toHaveLength(2);
    expect(problems.getByText("Database: not working")).toBeInTheDocument();
    expect(problems.getByText("The database cannot be read")).toBeInTheDocument();
    expect(problems.getByText("uv: look at this")).toBeInTheDocument();
    expect(screen.queryByText("Everything the studio needs is here.")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Tools you can add" })).not.toBeInTheDocument();
    replies["GET /api/v1/studio/doctor"] = { ...DOCTOR, research_tools: [] };
    press("Check again");
    expect(await screen.findByText("Everything the studio needs is here.")).toBeInTheDocument();
  });

  it("lets you go on when the check fails", async () => {
    replies["GET /api/v1/studio/doctor"] = refuse("No answer", 500);
    await goTo("This computer");
    expect(await screen.findByText(/Could not load the check/)).toBeInTheDocument();
    press("Continue");
    await heading("Who can open the studio?");
  });
});

describe("network and tools", () => {
  const start = async () => {
    await goTo("Network & tools");
    await heading("Who can open the studio?");
  };

  it("asks for a password only when others may open it, and saves with Finish", async () => {
    await start();
    expect(screen.getByRole("radio", { name: "Only this computer" })).toBeChecked();
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Other devices in my network too" }));
    expect(screen.getByText("http://192.168.1.42:8790")).toBeInTheDocument();
    expect(screen.queryByText("http://127.0.0.1:8790")).not.toBeInTheDocument();
    expect(screen.getByText(/The connection is not encrypted/)).toBeInTheDocument();
    expect(screen.getByText("Restart the studio afterwards, so that they can open it.")).toBeInTheDocument();
    press("Finish");
    expect(await screen.findByRole("alert")).toHaveTextContent("Use at least 8 characters.");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "longpassword" } });
    fireEvent.change(screen.getByLabelText("Repeat it"), { target: { value: "longpasswort" } });
    press("Finish");
    expect(await screen.findByRole("alert")).toHaveTextContent("The two passwords are not the same.");
    fireEvent.change(screen.getByLabelText("Repeat it"), { target: { value: "longpassword" } });
    expect(bodies("PATCH /api/v1/settings")).toEqual([]);
    press("Finish");
    expect(await screen.findByText("The projects page")).toBeInTheDocument();
    expect(bodies("POST /api/v1/auth/password")).toEqual([
      { new_password: "longpassword", revoke_other_sessions: true },
    ]);
    expect(bodies("PATCH /api/v1/settings")).toEqual([
      { lan_mode_enabled: true, bind_host: "0.0.0.0" },
      { setup_completed: true },
    ]);
  });

  it("does not send the password again when only the rest failed", async () => {
    replies["PATCH /api/v1/settings"] = refuse("The address is taken", 409);
    await start();
    fireEvent.click(screen.getByRole("radio", { name: "Other devices in my network too" }));
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "longpassword" } });
    fireEvent.change(screen.getByLabelText("Repeat it"), { target: { value: "longpassword" } });
    press("Finish");
    expect(await screen.findByRole("alert")).toHaveTextContent("The address is taken");
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    replies["PATCH /api/v1/settings"] = SETTINGS;
    press("Finish");
    expect(await screen.findByText("The projects page")).toBeInTheDocument();
    expect(bodies("POST /api/v1/auth/password")).toHaveLength(1);
  });

  it("does not ask for a password that is there, and leaves an open studio as it is", async () => {
    replies["GET /api/v1/auth/status"] = { ...AUTH, password_set: true, lan_mode_enabled: true };
    replies["GET /api/v1/settings"] = { ...SETTINGS, lan_mode_enabled: true, bind_host: "192.168.1.42" };
    await start();
    expect(screen.getByRole("radio", { name: "Other devices in my network too" })).toBeChecked();
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    expect(screen.queryByText(/Restart the studio afterwards/)).not.toBeInTheDocument();
    press("Finish");
    await screen.findByText("The projects page");
    expect(bodies("PATCH /api/v1/settings")).toEqual([{ setup_completed: true }]);
  });

  it("adds the basic tools in one go", async () => {
    await start();
    const tools = within(screen.getByRole("region", { name: "Tools for your agent" }));
    expect(await tools.findByText("Not added yet: arXiv and DuckDB.")).toBeInTheDocument();
    expect(screen.queryByText(/Kaggle/)).not.toBeInTheDocument();
    replies["GET /api/v1/studio/mcp-presets"] = {
      presets: PRESETS.presets.map((p) => ({ ...p, installed: true })),
      total: 4,
    };
    fireEvent.click(tools.getByRole("button", { name: "Add them" }));
    expect(await tools.findByText("Your agent has the basic tools.")).toBeInTheDocument();
    expect(bodies("POST /api/v1/studio/mcp-presets/install-essentials")).toEqual([{}]);
    expect(tools.getByRole("link", { name: "Upstream Tools" })).toHaveAttribute("href", "/servers");
  });
});
