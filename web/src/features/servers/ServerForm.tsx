import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, X } from "lucide-react";
import { askToDiscard } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { ConnectionTest } from "./ConnectionTest";
import type { McpPresetDTO } from "./queries";
import { SecretVaultPicker } from "./SecretVaultPicker";
import {
  extractApiValidationErrors,
  joinCommandLine,
  splitCommandLine,
  suggestSlug,
  TRANSPORT_LABELS,
  type RestartPolicy,
  type ServerTestRequestDTO,
  type ServerTestResponseDTO,
  type SessionMode,
  type StartupMode,
  type UpstreamServerCreateRequest,
  type UpstreamServerDTO,
  type UpstreamServerUpdateRequest,
  type UpstreamTransport,
} from "./utils";

interface Pair {
  id: number;
  key: string;
  value: string;
}

let nextPairId = 1;
const newPair = (key = "", value = ""): Pair => ({ id: nextPairId++, key, value });
const toPairs = (record: Record<string, string> | undefined) =>
  Object.entries(record ?? {}).map(([key, value]) => newPair(key, value));
const toRecord = (pairs: Pair[]) =>
  Object.fromEntries(pairs.filter((p) => p.key.trim()).map((p) => [p.key.trim(), p.value]));

function startingValues(server: UpstreamServerDTO | null, preset: McpPresetDTO | null) {
  const from = server ?? preset;
  return {
    name: from?.display_name ?? "",
    /** Follows the name until it is typed or the server has one. */
    slug: from?.slug ?? (null as string | null),
    transport: (from?.transport ?? "stdio") as UpstreamTransport,
    commandLine: joinCommandLine(from?.command ?? "", from?.args ?? []),
    folder: server?.cwd ?? "",
    url: from?.url ?? "",
    plainEncoding: server?.accept_encoding_identity ?? false,
    env: toPairs(from?.env_refs),
    headers: toPairs(from?.headers_refs),
    sessions: (server?.session_mode ?? "shared_pool") as SessionMode,
    startup: (from?.startup_mode ?? "eager") as StartupMode,
    restart: (server?.restart_policy ?? "on_failure") as RestartPolicy,
    maxSessions: server?.max_sessions ?? 8,
    ping: server?.ping_interval_s ?? 30,
    timeout: server?.request_timeout_s ?? 60,
    tags: (from?.tags ?? []).join(", "),
    enabled: server?.enabled ?? true,
    giveToRoles: !server,
  };
}
type Values = ReturnType<typeof startingValues>;

/** Fields inside "More choices": a problem with one of them opens it. */
const FOLDED = [
  "slug",
  "cwd",
  "session_mode",
  "startup_mode",
  "restart_policy",
  "max_sessions",
  "ping_interval_s",
  "request_timeout_s",
  "tags",
];

/** Adds a server, or edits the given one. Mount it to open it. */
export function ServerForm({
  server,
  preset,
  onClose,
}: {
  server: UpstreamServerDTO | null;
  preset: McpPresetDTO | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const dialogRef = useDialog({ open: true, onClose, confirmDiscard: askToDiscard });
  const [start] = useState(() => startingValues(server, preset));
  const [values, setValues] = useState(start);
  const [more, setMore] = useState(false);
  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setValues((was) => ({ ...was, [key]: value }));

  const isCommand = values.transport === "stdio";
  const pairsKey = isCommand ? "env" : "headers";
  const pairs = values[pairsKey];
  const slug = (values.slug ?? suggestSlug(values.name)).trim();
  // An untouched command goes back exactly as it came.
  const command =
    server && values.commandLine === start.commandLine
      ? { command: server.command ?? "", args: server.args ?? [] }
      : splitCommandLine(values.commandLine);
  const target = isCommand
    ? {
        command: command.command || null,
        args: command.args,
        cwd: values.folder.trim() || null,
        env_refs: toRecord(values.env),
      }
    : { url: values.url.trim() || null, headers_refs: toRecord(values.headers) };

  const testM = useMutation({
    mutationFn: (newerWay: boolean) => {
      const body: ServerTestRequestDTO = {
        server_id: server?.id ?? null,
        slug: slug || null,
        transport: values.transport,
        timeout_s: Math.max(5, Math.min(120, values.timeout || 20)),
        try_upgrade_streamable_http: newerWay,
        ...target,
        ...(isCommand ? {} : { accept_encoding_identity: values.plainEncoding }),
      };
      return api.post<ServerTestResponseDTO>("/api/v1/servers/test", body);
    },
  });
  const triedNewer = testM.variables === true;
  const newerWorks =
    triedNewer && testM.data?.ok && testM.data.transport_tested === "streamable_http";

  const saveM = useMutation({
    mutationFn: () => {
      const body = {
        display_name: values.name.trim(),
        slug,
        transport: values.transport,
        enabled: values.enabled,
        tags: values.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        session_mode: values.sessions,
        startup_mode: values.startup,
        restart_policy: values.restart,
        max_sessions: values.maxSessions,
        ping_interval_s: values.ping,
        request_timeout_s: values.timeout,
        accept_encoding_identity: values.plainEncoding,
        ...target,
      };
      if (server) {
        return api.patch<UpstreamServerDTO>(
          `/api/v1/servers/${server.id}`,
          body satisfies UpstreamServerUpdateRequest
        );
      }
      const create: UpstreamServerCreateRequest & { grant_roles?: string[] } = {
        ...body,
        ...(values.giveToRoles ? { grant_roles: ["lead-researcher", "data-curator"] } : {}),
      };
      return api.post<UpstreamServerDTO>("/api/v1/servers", create);
    },
    onSuccess: (saved) => {
      for (const key of ["servers", "mcp-presets"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      pushToast(`${server ? "Saved" : "Added"} ${saved.display_name}`);
      onClose();
    },
    onError: (err) => {
      const { fields } = extractApiValidationErrors(err);
      if (FOLDED.some((field) => fields[field])) setMore(true);
    },
  });
  const problems = saveM.isError ? extractApiValidationErrors(saveM.error) : null;
  const wrong = (field: string) =>
    problems?.fields[field] && <p className="text-sm text-danger">{problems.fields[field]}</p>;

  const title = server ? `Edit ${server.display_name}` : preset ? `Add ${preset.display_name}` : "Add server";

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-xs focus:outline-none"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveM.mutate();
        }}
        className="flex h-full w-full max-w-xl flex-col border-l border-border bg-card text-card-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 className="text-base font-semibold">{title}</h2>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {problems && (
            <p role="alert" className="text-sm text-danger">
              {problems.general}
            </p>
          )}

          <div className="space-y-1">
            <Field label="Name">
              <Input
                data-autofocus
                required
                value={values.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder="e.g., GitHub"
              />
            </Field>
            {wrong("display_name")}
          </div>

          <Field label="Where it runs">
            <select
              value={values.transport}
              onChange={(e) => {
                set("transport", e.target.value as UpstreamTransport);
                testM.reset();
              }}
              className={selectClass}
            >
              {Object.entries(TRANSPORT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>

          {isCommand ? (
            <div className="space-y-1">
              <Field label="Command that starts it">
                <Input
                  value={values.commandLine}
                  onChange={(e) => set("commandLine", e.target.value)}
                  placeholder='npx -y some-server "/my data"'
                  spellCheck={false}
                  className="font-mono text-xs"
                />
              </Field>
              {preset?.needs_path_config && (
                <p className="text-sm text-muted-foreground">
                  Replace the path in it with your own file or folder.
                </p>
              )}
              {wrong("command")}
              {wrong("args")}
            </div>
          ) : (
            <div className="space-y-2">
              <Field label="Address">
                <Input
                  type="url"
                  value={values.url}
                  onChange={(e) => set("url", e.target.value)}
                  placeholder={`https://example.com/${values.transport === "sse" ? "sse" : "mcp"}`}
                  className="font-mono text-xs"
                />
              </Field>
              {wrong("url")}
              {values.transport === "sse" && (
                <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={testM.isPending || !values.url.trim()}
                    onClick={() => testM.mutate(true)}
                  >
                    {testM.isPending && triedNewer ? "Checking..." : "Check for a newer way"}
                  </Button>
                  {newerWorks ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        set("transport", "streamable_http");
                        set("url", values.url.trim().replace(/\/sse$/, "/mcp"));
                        testM.reset();
                      }}
                    >
                      It works. Use it
                    </Button>
                  ) : (
                    triedNewer && !testM.isPending && <span>Not available. Keep this one.</span>
                  )}
                </div>
              )}
            </div>
          )}

          <Pairs
            title={isCommand ? "Keys and settings" : "Headers"}
            isEnv={isCommand}
            pairs={pairs}
            onChange={(next) => set(pairsKey, next)}
          />

          {!server && (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={values.giveToRoles}
                onChange={(e) => set("giveToRoles", e.target.checked)}
                className="mt-1 h-4 w-4 accent-primary"
              />
              Let Lead Researcher and Data Curator on this computer use it
            </label>
          )}

          <Fold
            title="More choices"
            hint="short name, starting, limits"
            open={more}
            onToggle={setMore}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Field label="Short name, put before its tools">
                  <Input
                    value={values.slug ?? suggestSlug(values.name)}
                    onChange={(e) => set("slug", e.target.value)}
                    placeholder="github"
                  />
                </Field>
                {wrong("slug")}
              </div>
              <Field label="Tags, separated by commas">
                <Input value={values.tags} onChange={(e) => set("tags", e.target.value)} />
              </Field>
              {isCommand && (
                <div className="space-y-1 sm:col-span-2">
                  <Field label="Folder to start it in">
                    <Input
                      value={values.folder}
                      onChange={(e) => set("folder", e.target.value)}
                      placeholder="/srv/workspace"
                    />
                  </Field>
                  {wrong("cwd")}
                </div>
              )}
              <Field label="Start it">
                <select
                  value={values.startup}
                  onChange={(e) => set("startup", e.target.value as StartupMode)}
                  className={selectClass}
                >
                  <option value="eager">With the studio</option>
                  <option value="on_demand">When it is first used</option>
                </select>
              </Field>
              <Field label="Start it again">
                <select
                  value={values.restart}
                  onChange={(e) => set("restart", e.target.value as RestartPolicy)}
                  className={selectClass}
                >
                  <option value="on_failure">After a crash</option>
                  <option value="always">Whenever it stops</option>
                  <option value="never">Never</option>
                </select>
              </Field>
              <Field label="Agents">
                <select
                  value={values.sessions}
                  onChange={(e) => set("sessions", e.target.value as SessionMode)}
                  className={selectClass}
                >
                  <option value="shared_pool">Share one connection</option>
                  <option value="per_session">Get one each</option>
                </select>
              </Field>
              <NumberField
                label="Connections at most"
                min={1}
                max={128}
                value={values.maxSessions}
                onChange={(n) => set("maxSessions", n || 1)}
              />
              <NumberField
                label="Give up after (seconds)"
                min={5}
                max={600}
                value={values.timeout}
                onChange={(n) => set("timeout", n || 60)}
              />
              <NumberField
                label="Check on it every (seconds)"
                min={5}
                max={300}
                value={values.ping}
                onChange={(n) => set("ping", n || 30)}
              />
              <div className="space-y-2 sm:col-span-2">
                <label className="flex w-fit items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.enabled}
                    onChange={(e) => set("enabled", e.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                  Switched on
                </label>
                {!isCommand && (
                  <label className="flex w-fit items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={values.plainEncoding}
                      onChange={(e) => set("plainEncoding", e.target.checked)}
                      className="h-4 w-4 accent-primary"
                    />
                    Ask for uncompressed answers
                  </label>
                )}
              </div>
            </div>
          </Fold>

          <ConnectionTest
            result={triedNewer ? null : (testM.data ?? null)}
            isTesting={testM.isPending && !triedNewer}
            error={testM.isError ? extractApiValidationErrors(testM.error).general : null}
            onRun={() => testM.mutate(false)}
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-5 py-3.5">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saveM.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={saveM.isPending}>
            {saveM.isPending ? "Saving..." : server ? "Save" : "Add server"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </Field>
  );
}

/** Names with values. A value can point to a stored secret, so that no key is written down here. */
function Pairs({
  title,
  isEnv,
  pairs,
  onChange,
}: {
  title: ReactNode;
  isEnv: boolean;
  pairs: Pair[];
  onChange: (pairs: Pair[]) => void;
}) {
  const update = (id: number, patch: Partial<Pair>) =>
    onChange(pairs.map((pair) => (pair.id === id ? { ...pair, ...patch } : pair)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium">{title}</legend>
      {pairs.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Keep passwords and keys in the vault: press Vault to store or choose one.
        </p>
      )}
      {pairs.map((pair) => (
        <div key={pair.id} className="flex flex-wrap items-center gap-2">
          <Input
            value={pair.key}
            onChange={(e) => update(pair.id, { key: e.target.value })}
            placeholder={isEnv ? "GITHUB_TOKEN" : "Authorization"}
            aria-label={isEnv ? "Setting name" : "Header name"}
            className={cn("w-40 flex-1 font-mono text-xs")}
          />
          <Input
            value={pair.value}
            onChange={(e) => update(pair.id, { value: e.target.value })}
            placeholder="${secret:GITHUB_TOKEN}"
            aria-label={isEnv ? "Setting value" : "Header value"}
            className="w-40 flex-1 font-mono text-xs"
          />
          <SecretVaultPicker onSelectRef={(ref) => update(pair.id, { value: ref })} />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove ${pair.key || "this line"}`}
            onClick={() => onChange(pairs.filter((other) => other.id !== pair.id))}
            className="h-8 w-8 text-muted-foreground hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onChange([...pairs, newPair()])}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        {isEnv ? "Add key or setting" : "Add header"}
      </Button>
    </fieldset>
  );
}
