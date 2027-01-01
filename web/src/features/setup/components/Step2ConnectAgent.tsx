import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Terminal,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { ApiClientError, api, type ApiSchemas } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { sseStore, type ClientConnectedEvent } from "@/lib/sse";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { STARTER_RESEARCH_PROMPT } from "./HowStudioWorksBanner";
import type { AgentDTO } from "../types";

type AgentListResponse = ApiSchemas["AgentListResponse"];
type ClientTokenCreateResponse = ApiSchemas["ClientTokenCreateResponse"];

interface HarnessOption {
  id: string;
  label: string;
  hint: string;
}

const HARNESS_OPTIONS: HarnessOption[] = [
  { id: "claude-code", label: "Claude Code", hint: "~/.claude.json" },
  { id: "codex", label: "Codex CLI", hint: "~/.codex/config.toml" },
  { id: "antigravity", label: "Antigravity", hint: "~/.gemini/antigravity/mcp_config.json" },
  { id: "cursor", label: "Cursor", hint: "~/.cursor/mcp.json" },
  { id: "opencode", label: "OpenCode", hint: "~/.config/opencode/opencode.json" },
  { id: "gemini", label: "Gemini CLI", hint: "~/.gemini/settings.json" },
  { id: "claude-desktop", label: "Claude Desktop", hint: "claude_desktop_config.json" },
];

interface Step2ConnectAgentProps {
  onBack: () => void;
  onNext: () => void;
}

export function Step2ConnectAgent({ onBack, onNext }: Step2ConnectAgentProps) {
  const [harness, setHarness] = useState<string>("claude-code");
  const [agents, setAgents] = useState<AgentDTO[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [minting, setMinting] = useState(false);
  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [mintedPrefix, setMintedPrefix] = useState<string | null>(null);
  const [mintError, setMintError] = useState<string | null>(null);
  const [setupMethod, setSetupMethod] = useState<"command" | "prompt">("command");
  const [connectedEvent, setConnectedEvent] =
    useState<ClientConnectedEvent | null>(null);

  useEffect(() => {
    let active = true;
    api
      .get<AgentListResponse>("/api/v1/agents")
      .then((res) => {
        if (!active) return;
        setAgents(res.items ?? []);
      })
      .catch(() => {
        // Non-fatal: user can still copy the CLI setup command.
      })
      .finally(() => {
        if (active) setLoadingAgents(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    sseStore.connect({ topics: ["client.connected", "server.health"] });
    const unsub = sseStore.subscribe("client.connected", (payload) => {
      setConnectedEvent(payload);
    });
    return () => {
      unsub();
    };
  }, []);

  const leadAgent = useMemo(() => {
    const localLead = agents.find(
      (a) => a.machine_slug === "local" && a.slug === "lead-researcher"
    );
    if (localLead) return localLead;
    const anyLead = agents.find((a) => a.slug === "lead-researcher");
    return anyLead ?? agents[0] ?? null;
  }, [agents]);

  const activeHarness =
    HARNESS_OPTIONS.find((h) => h.id === harness) ?? HARNESS_OPTIONS[0];

  const baseUrl =
    typeof window !== "undefined" && window.location.origin
      ? window.location.origin
      : "http://127.0.0.1:8790";
  const mcpUrl = `${baseUrl}/mcp`;
  const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(
    baseUrl
  );

  const cliCommand = isLoopback
    ? `ors setup-agent ${activeHarness.id} --verify`
    : `ors setup-agent ${activeHarness.id} --url ${mcpUrl} --use-env-token --verify`;

  const selfSetupPrompt = agentPrompts.selfConfigureHarness(
    mcpUrl,
    "Full Researcher",
    Boolean(mintedToken),
    {
      token: mintedToken ?? undefined,
      isLoopbackUrl: isLoopback,
    }
  );

  const isConnected = Boolean(
    connectedEvent || agents.some((a) => Boolean(a.last_seen_at))
  );

  const handleMintToken = async () => {
    if (!leadAgent) return;
    setMinting(true);
    setMintError(null);
    try {
      const res = await api.post<ClientTokenCreateResponse>(
        `/api/v1/agents/${leadAgent.id}/tokens`,
        {
          label: `setup-wizard:${activeHarness.id}`,
        }
      );
      setMintedToken(res.token);
      setMintedPrefix(res.token_record.token_prefix);
      pushToast("Generated one-time connection token");
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : "Could not generate a token.";
      setMintError(msg);
      pushToast(msg, "destructive");
    } finally {
      setMinting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="border-b border-border/60">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-lg">
              Step 2 — Connect Your AI Coding Agent
            </CardTitle>
            <CardDescription className="mt-1">
              Pick your coding harness and either run one terminal command or paste
              the self-setup prompt into your agent. Existing MCP servers are preserved.
            </CardDescription>
          </div>
          <div
            data-testid="connection-pulse"
            className={cn(
              "inline-flex items-center gap-2 text-xs font-medium",
              isConnected ? "text-success" : "text-warning"
            )}
          >
            {isConnected ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Connected ✓</span>
              </>
            ) : (
              <>
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-warning-fill opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-warning-fill" />
                </span>
                <span>Waiting to connect…</span>
              </>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-primary/25 bg-primary/[0.04] px-3.5 py-2.5 text-xs">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-foreground">
              Most important step: chat with your coding agent — don&apos;t do everything manually in Studio
            </p>
            <p className="text-muted-foreground">
              Once connected, your agent handles literature sweeps, scripts, figures, and drafts via MCP. Try pasting this first prompt in your agent:
            </p>
            <code className="block rounded border border-border/70 bg-background/80 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
              {STARTER_RESEARCH_PROMPT}
            </code>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 gap-1 px-2 text-xs"
            onClick={() => {
              void copyToClipboard(STARTER_RESEARCH_PROMPT).then((ok) => {
                pushToast(
                  ok ? "Starter prompt copied." : "Could not copy prompt.",
                  ok ? "default" : "destructive"
                );
              });
            }}
          >
            <Copy className="h-3 w-3" aria-hidden="true" />
            Copy prompt
          </Button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Choose Your Harness
          </div>
          <div className="flex flex-wrap gap-2" role="radiogroup" onKeyDown={moveAndSelect} aria-label="AI coding harness">
            {HARNESS_OPTIONS.map((opt) => {
              const selected = opt.id === activeHarness.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setHarness(opt.id)}
                  className={cn(
                    "rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:bg-muted/60"
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            Target config file:{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
              {activeHarness.hint}
            </code>
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Agent connection method"
          className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={setupMethod === "command"}
            onClick={() => setSetupMethod("command")}
            className={cn(
              "rounded-md px-3 py-1.5 font-medium transition-colors",
              setupMethod === "command"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Option A — One-Command Setup
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={setupMethod === "prompt"}
            onClick={() => setSetupMethod("prompt")}
            className={cn(
              "rounded-md px-3 py-1.5 font-medium transition-colors",
              setupMethod === "prompt"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Option B — Paste Prompt Into Agent
          </button>
        </div>

        {setupMethod === "command" && (
        <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Terminal className="h-4 w-4 text-primary" />
              Option A — One-Command Setup (Recommended)
            </div>
            <Tag>
              Auto-creates token &amp; backup
            </Tag>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2.5">
            <code
              className="break-all font-mono text-xs text-foreground"
              data-testid="setup-agent-cli-cmd"
            >
              {cliCommand}
            </code>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() =>
                copyToClipboard(cliCommand, {
                  label: `${activeHarness.label} setup command`,
                })
              }
            >
              <Copy className="h-3.5 w-3.5" />
              Copy Command
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {isLoopback
              ? "Run this in your terminal on this computer. It mints a scoped Full Researcher access-role token, updates your harness config safely with 0600 permissions, and checks the live MCP handshake."
              : "Since you are viewing from a remote address, first generate a token below (or on Connect Agent), export ORS_TOKEN in your remote shell, and run the command."}
          </p>
        </div>
        )}

        {setupMethod === "prompt" && (
        <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">
                Option B — Paste Self-Setup Prompt Into Your Agent
              </div>
              <p className="text-xs text-muted-foreground">
                No terminal? Optionally mint a one-time token here, then copy the prompt
                straight into {activeHarness.label}.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loadingAgents || !leadAgent || minting}
                onClick={() => void handleMintToken()}
                data-testid="setup-mint-token-btn"
              >
                {minting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                {mintedToken ? "Rotate One-Time Token" : "Generate One-Time Token"}
              </Button>
              <AgentPromptButton
                prompt={selfSetupPrompt}
                label={
                  mintedToken
                    ? "Copy Prompt (With Token)"
                    : "Copy Self-Setup Prompt"
                }
                variant="secondary"
                size="sm"
                testId="setup-copy-self-prompt-btn"
              />
            </div>
          </div>

          {mintedToken && (
            <div
              data-testid="setup-minted-token-notice"
              className="rounded-md border border-warning-fill/40 bg-warning-fill/10 px-3 py-2 text-xs text-foreground"
            >
              One-time token minted (prefix{" "}
              <code className="font-mono font-semibold">{mintedPrefix}</code>).
              It is included in the Copy Prompt button above and will not be shown again
              after you leave this screen.
            </div>
          )}

          {mintError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {mintError}
            </div>
          )}
        </div>
        )}

        {connectedEvent && (
          <div className="rounded-md border border-success-fill/30 bg-success-fill/10 px-4 py-3 text-xs text-success">
            Live client connected:{" "}
            <span className="font-semibold">{connectedEvent.client_name}</span>{" "}
            <span className="font-mono">({connectedEvent.client_version})</span> via{" "}
            <span className="font-mono">{connectedEvent.transport}</span> from{" "}
            <span className="font-mono">{connectedEvent.client_ip}</span>.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            Need multi-device tokens or read-only reviewer roles?
          </span>
          <div className="flex items-center gap-3">
            <Link
              to="/snippets"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Connect Agent
              <ExternalLink className="h-3 w-3" />
            </Link>
            <Link
              to="/clients"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Access &amp; Roles
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-border/60 pt-4">
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            type="button"
            onClick={onNext}
            data-testid="step2-continue-btn"
          >
            Continue: System Readiness
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
