import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { factLinkClass, Status } from "@/components/ui/status";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api, type ApiSchemas } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { checkAddress } from "./addresses";
import { CodeBlock } from "./highlight";

type Snippets = ApiSchemas["AgentSnippetsResponseDTO"];
type TestResult = ApiSchemas["ServerTestResponseDTO"];
export type RouteStyle = "unified" | "explicit";

const APPS = [
  { id: "cursor", label: "Cursor" },
  { id: "claude_code", label: "Claude Code" },
  { id: "claude_desktop", label: "Claude Desktop" },
  { id: "codex", label: "Codex" },
  { id: "opencode", label: "OpenCode" },
  { id: "curl", label: "Terminal test" },
] as const;

const DESKTOP_WAYS = [
  { variant: "remote_http", label: "Directly" },
  { variant: "stdio_connect", label: "Through the ors command" },
  { variant: "stdio_uvx_proxy", label: "Through uvx, with nothing installed" },
];

/** For people who would rather edit the agent's settings file themselves. */
export function ManualSetup({
  data,
  token,
  onToken,
  onAddress,
  route,
  onRoute,
}: {
  data: Snippets;
  /** Stays in this browser: it is put into the text here and never sent along. */
  token: string;
  onToken: (token: string) => void;
  onAddress: (url: string) => void;
  route: RouteStyle;
  onRoute: (route: RouteStyle) => void;
}) {
  const [app, setApp] = useState<(typeof APPS)[number]["id"]>("cursor");
  const [desktopWay, setDesktopWay] = useState("remote_http");
  const [copied, setCopied] = useState(false);

  const ofApp = data.snippets.filter((s) => s.client === app);
  const snippet = ofApp.find((s) => s.variant === desktopWay) ?? ofApp[0];
  const text = snippet
    ? token.trim()
      ? snippet.content.split(data.token_placeholder || "<YOUR_ORS_TOKEN>").join(token.trim())
      : snippet.content
    : "";

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Agent"
        onKeyDown={moveAndSelect}
        className="flex items-center gap-1 overflow-x-auto border-b border-border"
      >
        {APPS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={app === id}
            tabIndex={app === id ? 0 : -1}
            onClick={() => setApp(id)}
            className={cn(
              "-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              app === id
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {app === "claude_desktop" && ofApp.length > 1 && (
        <Field label="How it connects" className="max-w-sm">
          <select
            value={desktopWay}
            onChange={(e) => setDesktopWay(e.target.value)}
            className={selectClass}
          >
            {DESKTOP_WAYS.filter((way) => ofApp.some((s) => s.variant === way.variant)).map(
              (way) => (
                <option key={way.variant} value={way.variant}>
                  {way.label}
                </option>
              )
            )}
          </select>
        </Field>
      )}

      {snippet && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words font-mono text-xs text-muted-foreground">
              {snippet.file_path_hint}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                void copyToClipboard(text, { label: snippet.title }).then((res) => {
                  if (!res.ok) return;
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                })
              }
            >
              {copied ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <CodeBlock
            content={text}
            language={snippet.language}
            aria-label={`${snippet.title} config snippet`}
          />
          {snippet.notes && <p className="text-sm text-muted-foreground">{snippet.notes}</p>}
        </div>
      )}

      {app === "curl" && <ConnectionTest url={data.endpoint_url} token={token.trim()} />}

      <Fold title="Use another token or address">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Token (stays in this browser)">
            <Input
              type="password"
              value={token}
              onChange={(e) => onToken(e.target.value)}
              placeholder="ors_..."
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <OtherAddress current={data.base_url} onAddress={onAddress} />
          {data.explicit_endpoint_url && (
            <label className="flex items-center gap-2 text-sm md:col-span-2">
              <input
                type="checkbox"
                checked={route === "explicit"}
                onChange={(e) => onRoute(e.target.checked ? "explicit" : "unified")}
                className="h-4 w-4 accent-primary"
              />
              Put the device and role in the address
            </label>
          )}
        </div>
      </Fold>
    </div>
  );
}

function OtherAddress({
  current,
  onAddress,
}: {
  current: string;
  onAddress: (url: string) => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        const checked = checkAddress(value);
        if ("error" in checked) return setError(checked.error);
        setError(null);
        onAddress(checked.url);
      }}
    >
      <div className="flex items-end gap-2">
        <Field label="Address of the studio" className="flex-1">
          <Input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            placeholder={current}
          />
        </Field>
        {value.trim() && (
          <Button type="submit" variant="outline">
            Use
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

function ConnectionTest({ url, token }: { url: string; token: string }) {
  const testM = useMutation({
    mutationFn: () =>
      api.post<TestResult>("/api/v1/servers/test", {
        transport: "streamable_http",
        url,
        headers_refs: token ? { Authorization: `Bearer ${token}` } : {},
        timeout_s: 10,
        try_upgrade_streamable_http: false,
      }),
  });
  const result = testM.data;
  const problem = result?.stages.find((stage) => stage.status === "failed");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={testM.isPending}
          onClick={() => testM.mutate()}
        >
          {testM.isPending ? "Testing..." : "Test from here"}
        </Button>
        {testM.isError && <Status tone="danger">{testM.error.message}</Status>}
        {result && (
          <Status tone={result.ok ? "success" : "danger"}>
            {result.ok
              ? `It works. ${result.stages[result.stages.length - 1]?.summary ?? ""}`
              : `It does not work. ${problem?.error || problem?.summary || ""}`}
          </Status>
        )}
      </div>
      {result && (
        <details className="text-sm">
          <summary className={cn(factLinkClass, "cursor-pointer text-muted-foreground")}>
            Details
          </summary>
          <ul className="mt-2 space-y-1 text-muted-foreground">
            {result.stages.map((stage) => (
              <li key={stage.stage}>
                <span className="font-medium capitalize text-foreground">{stage.stage}</span>:{" "}
                {stage.error || stage.summary}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
