import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import { ToastViewport } from "@/components/ui/toast";
import type { ApiSchemas } from "@/lib/api";
import SettingsPage from "./index";

type Settings = ApiSchemas["SettingsResponseDTO"];
type Secrets = ApiSchemas["SecretListResponseDTO"];
type Auth = ApiSchemas["AuthStatusResponse"];
type Handler = unknown | ((body: unknown, url: string) => unknown);

class Refusal {
  constructor(
    readonly status: number,
    readonly error: Record<string, unknown>
  ) {}
}

const secrets = (over: Partial<Secrets> = {}): Secrets => ({
  items: [
    {
      name: "GITHUB_TOKEN",
      backend: "keychain",
      masked_indicator: "••••••••",
      description: "Read only",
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
    {
      name: "OLD_KEY",
      backend: "keychain",
      masked_indicator: "••••••••",
      description: null,
      created_at: "2026-12-16T00:00:00Z",
      updated_at: "2026-12-16T00:00:00Z",
      referenced_by: [],
    },
  ],
  total: 2,
  vault_health: {
    active_backend: "keychain",
    available: true,
    banner_title: "Vault: OS Keychain (test)",
    detail: "Kept in the OS keychain.",
    env_file_available: true,
    env_file_detail: "host env only (.env absent)",
  },
  ...over,
});

const settings = (over: Partial<Settings> = {}, net: Partial<Settings["network_info"]> = {}): Settings => ({
  bind_host: "127.0.0.1",
  bind_port: 8790,
  lan_mode_enabled: false,
  allowed_hosts: ["studio.local"],
  allowed_origins: [],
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
  ...over,
  network_info: {
    candidate_urls: [
      { label: "Localhost (127.0.0.1)", url: "http://127.0.0.1:8790", kind: "loopback" },
      { label: "LAN IP (192.168.1.10)", url: "http://192.168.1.10:8790", kind: "lan_ip" },
    ],
    data_dir: "/data/ors",
    detected_hostname: "dev-host",
    detected_lan_ips: ["192.168.1.10"],
    detected_mdns_host: null,
    effective_bind_host: "127.0.0.1",
    effective_bind_port: 8790,
    effective_scheme: "http",
    in_container: false,
    password_set: true,
    restart_required: false,
    version: "1.0.0",
    ...net,
  },
});

const auth = (over: Partial<Auth> = {}): Auth => ({
  auth_mode: "loopback_unlocked",
  authenticated: true,
  lan_mode_enabled: false,
  password_set: false,
  password_updated_at: null,
  session: null,
  setup_completed: true,
  ...over,
});

const preferences = {
  active_model_preset: "byok",
  preset_base_urls: {},
  include_non_english_skills: false,
  default_domain_pack: "mathematics",
  enabled_domain_packs: ["mathematics"],
  allow_remote_job_exec: false,
  allowed_data_roots: [],
};

const preset = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  label: `${id} label`,
  tier: id,
  status: "available",
  allowed_data_tiers: ["public"],
  base_url: "",
  default_base_url: "",
  active: false,
  notes: `${id} notes`,
  snippets: { base_url: "", env_export: "", opencode_provider: "" },
  agent_prompt: "",
  ...over,
});

const presets = {
  active_preset_id: "byok",
  presets: [
    preset("byok", { active: true }),
    preset("local-ollama", {
      base_url: "http://127.0.0.1:11434/v1",
      default_base_url: "http://127.0.0.1:11434/v1",
      allowed_data_tiers: ["public", "deidentified", "restricted-phi"],
    }),
  ],
  snippets: {},
  preferences,
};

const packs = {
  domain_packs: [
    { id: "mathematics", group: "math_computing", label: "Mathematics", short_label: "Math", description: "", skills_count: 1, journals_count: 1, checklists_count: 1 },
    { id: "physics-and-engineering", group: "physical_earth", label: "Physics", short_label: "Physics", description: "", skills_count: 1, journals_count: 1, checklists_count: 1 },
  ],
};

/** Opens a tab with a made-up server. Returns the calls that change something. */
function open(tab: string, routes: Record<string, Handler> = {}) {
  const table: Record<string, Handler> = {
    "GET /api/v1/secrets": secrets(),
    "GET /api/v1/settings": settings(),
    "GET /api/v1/auth/status": auth(),
    "GET /api/v1/studio/hub/air-presets": presets,
    "GET /api/v1/studio/preferences": { preferences },
    "GET /api/v1/studio/domain-packs": packs,
    ...routes,
  };
  const calls: Array<{ call: string; body: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    if (method !== "GET") calls.push({ call: `${method} ${url}`, body });
    const handler = table[`${method} ${url}`];
    const answer = typeof handler === "function" ? handler(body, url) : handler;
    const [status, payload] =
      answer instanceof Refusal ? [answer.status, { error: answer.error }] : answer === undefined ? [404, {}] : [200, answer];
    return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/settings?tab=${tab}`]}>
        <SettingsPage />
        <AskViewport />
        <ToastViewport />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return calls;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const dialog = () => screen.findByRole("alertdialog");
const answer = async (name: string) => fireEvent.click(within(await dialog()).getByRole("button", { name }));
const unfold = (title: string | RegExp) => fireEvent.click(screen.getByText(title, { selector: "summary, summary *" }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Settings", () => {
  it("has one short word per section and marks the open one", async () => {
    open("models");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "AI model",
      "Defaults",
      "Appearance",
      "Privacy",
      "Secrets",
      "Network",
      "Password",
      "Backups",
    ]);
    fireEvent.click(screen.getByRole("tab", { name: "Secrets" }));
    expect(screen.getByRole("tab", { name: "Secrets" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Secrets" })).toBeInTheDocument();
    expect(await screen.findByText("GITHUB_TOKEN")).toBeInTheDocument();
  });
});

describe("Settings: AI model", () => {
  it("saves the choice with its address, and only when something changed", async () => {
    const calls = open("models", { "PUT /api/v1/studio/preferences": { preferences } });
    expect(await screen.findByRole("radio", { name: "Your own key" })).toBeChecked();
    expect(screen.getByText("For public data only.")).toBeInTheDocument();
    expect(button("Save")).toBeDisabled();
    expect(screen.getByText("Nothing to set here. Put the key in your agent.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "A model on this computer" }));
    expect(screen.getByText("For all data, also patient data.")).toBeInTheDocument();
    expect(screen.getByLabelText("Address")).toHaveValue("http://127.0.0.1:11434/v1");
    expect(screen.getByText('export OPENAI_BASE_URL="http://127.0.0.1:11434/v1"')).toBeInTheDocument();
    type("Address", "http://127.0.0.1:8000/v1");
    press("Save");
    await waitFor(() =>
      expect(calls).toEqual([
        {
          call: "PUT /api/v1/studio/preferences",
          body: {
            active_model_preset: "local-ollama",
            preset_base_urls: { "local-ollama": "http://127.0.0.1:8000/v1" },
          },
        },
      ])
    );
  });
});

describe("Settings: Defaults", () => {
  it("saves everything together and says when something is not saved yet", async () => {
    const calls = open("defaults", {
      "PUT /api/v1/studio/preferences": (body: unknown) => ({ preferences: { ...preferences, ...(body as object) } }),
    });
    const other = await screen.findByRole("checkbox", { name: "Show skills in other languages" });
    expect(button("Save")).toBeDisabled();
    expect(screen.queryByText("Not saved yet")).not.toBeInTheDocument();
    fireEvent.click(other);
    fireEvent.click(screen.getByRole("checkbox", { name: "Physics" }));
    fireEvent.change(screen.getByLabelText("Field for new projects"), { target: { value: "physics-and-engineering" } });
    unfold("Agents on other computers");
    fireEvent.click(screen.getByRole("checkbox", { name: "They may run a project's scripts here" }));
    type("Folders they may add data from", "/mnt/a\n\n /mnt/b ");
    expect(screen.getByText("Not saved yet")).toBeInTheDocument();
    press("Save");
    await waitFor(() => expect(screen.queryByText("Not saved yet")).not.toBeInTheDocument());
    expect(calls).toEqual([
      {
        call: "PUT /api/v1/studio/preferences",
        body: {
          include_non_english_skills: true,
          default_domain_pack: "physics-and-engineering",
          enabled_domain_packs: ["mathematics", "physics-and-engineering"],
          fields_onboarding_completed: true,
          allow_remote_job_exec: true,
          allowed_data_roots: ["/mnt/a", "/mnt/b"],
        },
      },
    ]);
    expect(button("Save")).toBeDisabled();
  });

  it("shows on the closed line that agents elsewhere are allowed to do something", async () => {
    open("defaults", {
      "GET /api/v1/studio/preferences": { preferences: { ...preferences, allow_remote_job_exec: true } },
    });
    expect(await screen.findByText("(may run scripts)")).toBeInTheDocument();
  });
});

describe("Settings: Secrets", () => {
  it("lists each secret with what uses it, and never shows a value", async () => {
    open("secrets");
    const rows = within(await screen.findByRole("list", { name: "Secrets" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("GITHUB_TOKEN");
    expect(rows[0]).toHaveTextContent("Used by GitHub MCP");
    expect(rows[0]).toHaveTextContent("Read only");
    expect(rows[1]).toHaveTextContent("Not used");
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
    expect(screen.queryByText(/cannot be used/)).not.toBeInTheDocument();
  });

  it("adds a secret, empties the value, and warns before it replaces one", async () => {
    const saved = { ...secrets().items[1], name: "OPENAI_KEY" };
    const calls = open("secrets", {
      "PUT /api/v1/secrets/OPENAI_KEY": { reloaded_servers: [], secret: saved },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Add a secret" }));
    expect(screen.getByLabelText("Value")).toHaveAttribute("type", "password");
    type("Name", "OLD_KEY");
    expect(screen.getByText("You already have OLD_KEY. Saving replaces it.")).toBeInTheDocument();
    type("Name", "OPENAI_KEY");
    expect(screen.queryByText(/Saving replaces it/)).not.toBeInTheDocument();
    expect(button("Save")).toBeDisabled();
    type("Value", "sk-made-up");
    press("Save");
    await waitFor(() =>
      expect(calls).toEqual([
        { call: "PUT /api/v1/secrets/OPENAI_KEY", body: { value: "sk-made-up", description: null } },
      ])
    );
    await waitFor(() => expect(screen.queryByLabelText("Value")).not.toBeInTheDocument());
    expect(await screen.findByText("Saved OPENAI_KEY")).toBeInTheDocument();
  });

  it("replaces a value from the row, with the name filled in", async () => {
    open("secrets");
    fireEvent.click(await screen.findByRole("button", { name: "Actions for GITHUB_TOKEN" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Replace the value" }));
    expect(screen.getByLabelText("Name")).toHaveValue("GITHUB_TOKEN");
    expect(screen.getByLabelText("Note (optional)")).toHaveValue("Read only");
    expect(screen.getByLabelText("Value")).toHaveValue("");
  });

  it("asks before deleting and names what stops working", async () => {
    const calls = open("secrets", {
      "DELETE /api/v1/secrets/GITHUB_TOKEN?force=true": { name: "GITHUB_TOKEN", deleted: true },
      "DELETE /api/v1/secrets/OLD_KEY": new Refusal(409, { code: "SECRET_IN_USE", message: "Secret is in use now" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for GITHUB_TOKEN" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await dialog()).toHaveTextContent("Delete GITHUB_TOKEN?");
    expect(await dialog()).toHaveTextContent("GitHub MCP uses it and stops working without it.");
    await answer("Cancel");
    expect(calls).toEqual([]);

    press("Actions for GITHUB_TOKEN");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await answer("Delete");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].call).toBe("DELETE /api/v1/secrets/GITHUB_TOKEN?force=true");

    // Nothing used it when the list was loaded, so nobody agreed to break something: no force.
    press("Actions for OLD_KEY");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await dialog()).toHaveTextContent("It cannot be brought back.");
    await answer("Delete");
    expect(await screen.findByText("Secret is in use now")).toBeInTheDocument();
    expect(calls[1].call).toBe("DELETE /api/v1/secrets/OLD_KEY");
  });

  it("takes a pasted .env file and says what happened to each line", async () => {
    const calls = open("secrets", {
      "POST /api/v1/secrets/bulk-env": {
        created: ["ALPHA_KEY"],
        updated: [],
        skipped: ["BETA_KEY"],
        errors: [{ key: "bad-key", message: "Invalid name" }],
        reloaded_servers: [],
      },
    });
    await screen.findByText("GITHUB_TOKEN");
    unfold("Paste a .env file");
    expect(button("Save secrets")).toBeDisabled();
    type("Lines of the file", "# comment\nALPHA_KEY=val1\nexport BETA_KEY=val2\nbadline");
    expect(screen.getByText("Found ALPHA_KEY and BETA_KEY. 1 line cannot be read.")).toBeInTheDocument();
    press("Save 2 secrets");
    expect(await screen.findByText("Saved 1 secret")).toBeInTheDocument();
    expect(screen.getByText("Left out, because it is there already or empty: BETA_KEY")).toBeInTheDocument();
    expect(screen.getByText("bad-key: Invalid name")).toBeInTheDocument();
    expect(screen.getByLabelText("Lines of the file")).toHaveValue("");
    expect(calls[0].body).toEqual({
      dotenv_text: "# comment\nALPHA_KEY=val1\nexport BETA_KEY=val2\nbadline",
      overwrite_existing: false,
    });
  });

  it("speaks up only when the vault does not work", async () => {
    const vault = secrets().vault_health;
    open("secrets", {
      "GET /api/v1/secrets": secrets({
        items: [],
        total: 0,
        vault_health: { ...vault, available: false, detail: "The key file is missing." },
      }),
    });
    expect(await screen.findByText("Secrets cannot be used right now. The key file is missing.")).toBeInTheDocument();
  });
});

describe("Settings: Network", () => {
  it("opens the studio to other devices and says how to reach it", async () => {
    const calls = open("network", {
      "PATCH /api/v1/settings": settings(
        { bind_host: "0.0.0.0", lan_mode_enabled: true },
        { restart_required: true }
      ),
    });
    expect(await screen.findByRole("radio", { name: "Only this computer" })).toBeChecked();
    expect(button("Save")).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Other devices in my network too" }));
    expect(screen.getByText("http://192.168.1.10:8790")).toBeInTheDocument();
    expect(screen.queryByText("http://127.0.0.1:8790")).not.toBeInTheDocument();
    expect(screen.getByText("The connection is not encrypted. Use it only in a network you trust.")).toBeInTheDocument();
    press("Save");
    expect(await screen.findByText("Restart the studio to use the new settings.")).toBeInTheDocument();
    expect(calls).toEqual([
      {
        call: "PATCH /api/v1/settings",
        body: {
          bind_host: "0.0.0.0",
          bind_port: 8790,
          lan_mode_enabled: true,
          allowed_hosts: ["studio.local"],
          allowed_origins: [],
          tls_enabled: false,
          tls_cert_path: null,
          tls_key_path: null,
        },
      },
    ]);
  });

  it("sends you to the password first, because the server would refuse", async () => {
    open("network", { "GET /api/v1/settings": settings({}, { password_set: false }) });
    fireEvent.click(await screen.findByRole("radio", { name: "Other devices in my network too" }));
    expect(screen.getByRole("link", { name: "Set a password first" })).toHaveAttribute("href", "/settings?tab=security");
    expect(button("Save")).toBeDisabled();
  });

  it("closes the studio again completely, and keeps a hand-made address until then", async () => {
    const calls = open("network", {
      "GET /api/v1/settings": settings({ bind_host: "100.64.0.7", lan_mode_enabled: true }),
      "PATCH /api/v1/settings": settings(),
    });
    expect(await screen.findByRole("radio", { name: "Other devices in my network too" })).toBeChecked();
    unfold("Advanced");
    expect(screen.getByLabelText("Address to listen on")).toHaveValue("100.64.0.7");
    expect(screen.queryByLabelText("Certificate file")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Only this computer" }));
    expect(screen.getByLabelText("Address to listen on")).toHaveValue("127.0.0.1");
    press("Save");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({ bind_host: "127.0.0.1", lan_mode_enabled: false });
  });

  it("checks the port before it sends anything", async () => {
    const calls = open("network");
    await screen.findByRole("radio", { name: "Only this computer" });
    unfold("Advanced");
    type("Port", "99999");
    press("Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("The port must be a number from 1 to 65535.");
    expect(calls).toEqual([]);
  });
});

describe("Settings: Password", () => {
  it("sets a first password and shows a refusal in plain sight", async () => {
    const calls = open("security", {
      "POST /api/v1/auth/password": new Refusal(429, {
        code: "RATE_LIMITED",
        message: "Too many attempts",
        details: { retry_after_s: 30 },
      }),
    });
    expect(await screen.findByText("No password. Anyone at this computer can open the studio.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    expect(screen.queryByText("Remove the password")).not.toBeInTheDocument();
    type("New password", "short");
    type("Repeat it", "short");
    press("Set password");
    expect(screen.getByRole("alert")).toHaveTextContent("Use at least 8 characters.");
    type("New password", "correct-horse");
    press("Set password");
    expect(screen.getByRole("alert")).toHaveTextContent("The two passwords are not the same.");
    expect(calls).toEqual([]);
    type("Repeat it", "correct-horse");
    press("Set password");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Too many attempts.*30s/));
    expect(calls[0].body).toEqual({
      current_password: null,
      new_password: "correct-horse",
      revoke_other_sessions: true,
    });
  });

  it("changes and removes a password only with the current one", async () => {
    const calls = open("security", {
      "GET /api/v1/auth/status": auth({ password_set: true }),
      "POST /api/v1/auth/password/clear": { password_set: false },
    });
    expect(await screen.findByLabelText("Current password")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Sign out everywhere else" })).toBeChecked();
    expect(button("Change password")).toBeInTheDocument();
    unfold("Remove the password");
    expect(button("Remove password")).toBeDisabled();
    type("Your password", "old-password");
    press("Remove password");
    await waitFor(() =>
      expect(calls).toEqual([
        { call: "POST /api/v1/auth/password/clear", body: { current_password: "old-password" } },
      ])
    );
  });

  it("does not offer to remove it while other devices can open the studio", async () => {
    open("security", { "GET /api/v1/auth/status": auth({ password_set: true, lan_mode_enabled: true }) });
    await screen.findByLabelText("Current password");
    unfold("Remove the password");
    expect(screen.getByText(/Other devices can open the studio, so it needs a password/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove password" })).not.toBeInTheDocument();
  });
});

describe("Settings: Backups", () => {
  const plan = {
    dry_run: true,
    mode: "merge",
    servers_added: 2,
    servers_updated: 1,
    machines_added: 0,
    machines_updated: 0,
    agents_added: 1,
    agents_updated: 0,
    rules_applied: 3,
    missing_secrets: ["GITHUB_TOKEN"],
  };
  const choose = (label: string, name: string, content = "servers: []") =>
    fireEvent.change(screen.getByLabelText(label), { target: { files: [new File([content], name)] } });

  it("says what a backup holds and what it leaves out", async () => {
    open("backups");
    expect(await screen.findByRole("button", { name: "Download a backup" })).toBeInTheDocument();
    expect(screen.getByText(/Not in it: the files of the Data page and saved papers/)).toBeInTheDocument();
    expect(screen.getByText(/It can hold your secrets too, so keep it private/)).toBeInTheDocument();
  });

  it("asks before it goes back, and then says that a restart is needed", async () => {
    const calls = open("backups", {
      "POST /api/v1/backup/restore-sqlite": { restored: true, rollback_backup: "/data/backups/pre.db.bak", note: "" },
    });
    await screen.findByRole("button", { name: "Choose a database file" });
    choose("Database file", "monday.db");
    expect(await dialog()).toHaveTextContent('Go back to "monday.db"?');
    expect(await dialog()).toHaveTextContent("Everything you changed since then is taken out of the studio.");
    await answer("Cancel");
    expect(calls).toEqual([]);
    choose("Database file", "monday.db");
    await answer("Go back");
    expect(await screen.findByText("Done. Restart the studio to finish.")).toBeInTheDocument();
    expect(screen.getByText("/data/backups/pre.db.bak")).toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });

  it("checks a connections file first and brings it in on the second press", async () => {
    const calls = open("backups", {
      "POST /api/v1/backup/import": (body: unknown) => ({ ...plan, dry_run: (body as { dry_run: boolean }).dry_run }),
    });
    await screen.findByRole("button", { name: "Download a backup" });
    unfold("Move connections to another studio");
    expect(screen.queryByRole("button", { name: "Bring them in" })).not.toBeInTheDocument();
    choose("Connections file", "config.json", "{}");
    expect(await screen.findByText("Adds 2 servers and 1 role. Changes 1 server.")).toBeInTheDocument();
    expect(screen.getByText("Add these secrets afterwards: GITHUB_TOKEN")).toBeInTheDocument();
    const sent = { content: "{}", format: "json", mode: "merge", collision_policy: "replace" };
    expect(calls.map((c) => c.body)).toEqual([{ ...sent, dry_run: true }]);

    fireEvent.change(screen.getByLabelText("When a name is there already"), { target: { value: "skip" } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ ...sent, collision_policy: "skip", dry_run: true });
    await waitFor(() => expect(button("Bring them in")).toBeEnabled());
    press("Bring them in");
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].body).toEqual({ ...sent, collision_policy: "skip", dry_run: false });
  });

  it("asks before it replaces every connection", async () => {
    const calls = open("backups", { "POST /api/v1/backup/import": { ...plan, mode: "replace" } });
    await screen.findByRole("button", { name: "Download a backup" });
    unfold("Move connections to another studio");
    choose("Connections file", "config.yaml");
    await screen.findByText(/^Adds 2 servers/);
    fireEvent.change(screen.getByLabelText("What happens to the ones you have"), { target: { value: "replace" } });
    expect(screen.queryByLabelText("When a name is there already")).not.toBeInTheDocument();
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(button("Bring them in")).toBeEnabled());
    press("Bring them in");
    expect(await dialog()).toHaveTextContent("Replace all your connections?");
    expect(await dialog()).toHaveTextContent("Every agent then needs a new access token.");
    await answer("Cancel");
    expect(calls).toHaveLength(2);
    press("Bring them in");
    await answer("Replace all");
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].body).toMatchObject({ mode: "replace", format: "yaml", dry_run: false });
  });

  it("does not offer to bring in a file that cannot be read", async () => {
    open("backups", { "POST /api/v1/backup/import": new Refusal(400, { code: "VALIDATION_ERROR", message: "No servers in it" }) });
    await screen.findByRole("button", { name: "Download a backup" });
    unfold("Move connections to another studio");
    choose("Connections file", "config.yaml");
    expect(await screen.findByRole("alert")).toHaveTextContent("No servers in it");
    expect(screen.queryByRole("button", { name: "Bring them in" })).not.toBeInTheDocument();
  });
});
