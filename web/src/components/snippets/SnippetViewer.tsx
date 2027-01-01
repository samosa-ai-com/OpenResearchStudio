import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  Globe,
  Info,
  KeyRound,
  Laptop,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import { api, ApiClientError, type ApiSchemas } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { useSseEvent, type ClientConnectedEvent } from "@/lib/sse";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { CodeBlock } from "./highlight";

type AgentSnippetsResponseDTO = ApiSchemas["AgentSnippetsResponseDTO"];
type ClientSnippetDTO = ApiSchemas["ClientSnippetDTO"];
type ClientTokenCreateResponse = ApiSchemas["ClientTokenCreateResponse"];
type ServerTestRequestDTO = ApiSchemas["ServerTestRequestDTO"];
type ServerTestResponseDTO = ApiSchemas["ServerTestResponseDTO"];
type CandidateBaseUrlDTO = ApiSchemas["CandidateBaseUrlDTO"];

type ClientTabId =
  | "cursor"
  | "claude_code"
  | "claude_desktop"
  | "codex"
  | "opencode"
  | "curl";

type ClaudeDesktopVariant =
  | "remote_http"
  | "stdio_connect"
  | "stdio_uvx_proxy";

interface TokenLifetimePreset {
  id: string;
  label: string;
  shortLabel: string;
  ttlDays: number | null;
}

const TOKEN_LIFETIME_PRESETS: TokenLifetimePreset[] = [
  {
    id: "1d",
    label: "1 Day / One-Time Setup (Recommended)",
    shortLabel: "1 Day (Recommended)",
    ttlDays: 1,
  },
  {
    id: "30d",
    label: "30 Days",
    shortLabel: "30 Days",
    ttlDays: 30,
  },
  {
    id: "never",
    label: "Never Expires",
    shortLabel: "Never Expires",
    ttlDays: null,
  },
];

const CLIENT_TABS: { id: ClientTabId; label: string }[] = [
  { id: "cursor", label: "Cursor" },
  { id: "claude_code", label: "Claude Code CLI" },
  { id: "claude_desktop", label: "Claude Desktop" },
  { id: "codex", label: "Codex TOML" },
  { id: "opencode", label: "OpenCode JSON" },
  { id: "curl", label: "curl Verify" },
];

const CLAUDE_DESKTOP_VARIANTS: {
  variant: ClaudeDesktopVariant;
  label: string;
}[] = [
  { variant: "remote_http", label: "Remote HTTP" },
  { variant: "stdio_connect", label: "ors connect (stdio)" },
  { variant: "stdio_uvx_proxy", label: "uvx mcp-proxy (fallback)" },
];

function validateBaseUrlInput(
  raw: string
): { ok: true; url: string } | { ok: false; error: string } {
  const cleaned = raw.trim();
  if (!cleaned) {
    return { ok: false, error: "Enter a gateway base URL." };
  }
  if (!cleaned.startsWith("http://") && !cleaned.startsWith("https://")) {
    return { ok: false, error: "URL must start with http:// or https://" };
  }
  try {
    const parsed = new URL(cleaned);
    if (!parsed.host) {
      return { ok: false, error: "URL must include a host." };
    }
    if (parsed.search || parsed.hash) {
      return {
        ok: false,
        error: "Base URL must not contain query parameters or fragments.",
      };
    }
  } catch {
    return { ok: false, error: "Invalid URL format." };
  }
  return { ok: true, url: cleaned.replace(/\/+$/, "") };
}

function candidateKindBadge(
  kind: CandidateBaseUrlDTO["kind"] | "tailscale" | string
): string {
  switch (kind) {
    case "tailscale":
      return "Tailscale";
    case "loopback":
      return "Loopback";
    case "lan_ip":
      return "LAN";
    case "mdns":
      return ".local";
    case "https":
      return "HTTPS";
    default:
      return kind.toUpperCase();
  }
}

export interface SnippetViewerProps {
  agentId: string;
  initialToken?: string;
  compact?: boolean;
  hideContextBar?: boolean;
}

export function SnippetViewer({
  agentId,
  initialToken = "",
  compact = false,
  hideContextBar = false,
}: SnippetViewerProps) {
  const inRouter = useInRouterContext();
  const queryClient = useQueryClient();

  const [selectedBaseUrl, setSelectedBaseUrl] = useState<string | null>(null);
  const [customUrlInput, setCustomUrlInput] = useState("");
  const [customUrlError, setCustomUrlError] = useState<string | null>(null);
  const [routeStyle, setRouteStyle] = useState<"unified" | "explicit">("unified");
  const [localToken, setLocalToken] = useState(initialToken);
  const [showToken, setShowToken] = useState(false);
  const [activeTab, setActiveTab] = useState<ClientTabId>("cursor");
  const [desktopVariant, setDesktopVariant] =
    useState<ClaudeDesktopVariant>("remote_http");
  const [copiedSnippetId, setCopiedSnippetId] = useState<string | null>(null);
  const [copiedMintedToken, setCopiedMintedToken] = useState(false);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [advancedSnippetOpen, setAdvancedSnippetOpen] = useState(false);
  const [pulseEvent, setPulseEvent] = useState<ClientConnectedEvent | null>(
    null
  );

  // Step 1 token minting state
  const [tokenLabel, setTokenLabel] = useState("harness-setup");
  const [selectedLifetimeId, setSelectedLifetimeId] = useState("1d");
  const [mintedToken, setMintedToken] =
    useState<ClientTokenCreateResponse | null>(null);
  const [mintError, setMintError] = useState<string | null>(null);

  useEffect(() => {
    if (initialToken) {
      setLocalToken(initialToken);
    }
  }, [initialToken]);

  useEffect(() => {
    setPulseEvent(null);
    setMintedToken(null);
    setMintError(null);
    setCopiedMintedToken(false);
  }, [agentId]);

  const handleClientConnected = useCallback(
    (event: ClientConnectedEvent) => {
      if (event.agent_id === agentId) {
        setPulseEvent(event);
      }
    },
    [agentId]
  );

  useSseEvent("client.connected", handleClientConnected);

  const snippetsQuery = useQuery({
    queryKey: ["agent-snippets", agentId, selectedBaseUrl, routeStyle],
    queryFn: () =>
      api.get<AgentSnippetsResponseDTO>(
        `/api/v1/agents/${encodeURIComponent(agentId)}/snippets`,
        {
          query: {
            ...(selectedBaseUrl ? { base_url: selectedBaseUrl } : {}),
            route_style: routeStyle,
          },
        }
      ),
    enabled: Boolean(agentId),
  });

  const data = snippetsQuery.data;

  const authStatusQ = useQuery({
    queryKey: ["auth", "status"],
    queryFn: () => api.get<{ lan_mode_enabled?: boolean }>("/api/v1/auth/status"),
    staleTime: 15_000,
    retry: 1,
  });

  useEffect(() => {
    if (data?.base_url && !selectedBaseUrl) {
      setCustomUrlInput(data.base_url);
    }
  }, [data?.base_url, selectedBaseUrl]);

  const mintTokenMutation = useMutation({
    mutationFn: (payload: { label: string; ttl_days: number | null }) =>
      api.post<ClientTokenCreateResponse>(
        `/api/v1/agents/${encodeURIComponent(agentId)}/tokens`,
        payload
      ),
    onSuccess: (res) => {
      setMintError(null);
      setMintedToken(res);
      setLocalToken(res.token);
      setCopiedMintedToken(false);
      void queryClient.invalidateQueries({ queryKey: ["agent-tokens", agentId] });
      void queryClient.invalidateQueries({ queryKey: ["all-tokens"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      void queryClient.invalidateQueries({
        queryKey: ["agent-snippets", agentId],
      });
      pushToast("Token generated and applied to manual snippets below");
    },
    onError: (err) => {
      setMintError(
        err instanceof Error ? err.message : "Failed to generate token."
      );
    },
  });

  const verifyMutation = useMutation({
    mutationFn: (payload: ServerTestRequestDTO) =>
      api.post<ServerTestResponseDTO>("/api/v1/servers/test", payload),
  });

  const activeSnippet: ClientSnippetDTO | null = useMemo(() => {
    if (!data?.snippets?.length) return null;
    if (activeTab === "claude_desktop") {
      const desktopSnippets = data.snippets.filter(
        (s) => s.client === "claude_desktop"
      );
      return (
        desktopSnippets.find((s) => s.variant === desktopVariant) ??
        desktopSnippets[0] ??
        null
      );
    }
    return (
      data.snippets.find((s) => s.client === activeTab || s.id === activeTab) ??
      data.snippets[0] ??
      null
    );
  }, [data?.snippets, activeTab, desktopVariant]);

  const renderedContent = useMemo(() => {
    if (!activeSnippet) return "";
    const placeholder = data?.token_placeholder || "<YOUR_ORS_TOKEN>";
    const trimmed = localToken.trim();
    if (!trimmed) return activeSnippet.content;
    return activeSnippet.content.split(placeholder).join(trimmed);
  }, [activeSnippet, data?.token_placeholder, localToken]);

  const desktopVariantsAvailable = useMemo(() => {
    if (!data?.snippets) return [];
    return CLAUDE_DESKTOP_VARIANTS.filter((v) =>
      data.snippets.some(
        (s) => s.client === "claude_desktop" && s.variant === v.variant
      )
    );
  }, [data?.snippets]);

  const hasExplicitVariant = Boolean(
    data?.explicit_endpoint_url && data.explicit_endpoint_url.length > 0
  );

  function handleMintToken(e: React.FormEvent) {
    e.preventDefault();
    const preset =
      TOKEN_LIFETIME_PRESETS.find((p) => p.id === selectedLifetimeId) ??
      TOKEN_LIFETIME_PRESETS[0];
    const cleanLabel = tokenLabel.trim() || "harness-setup";
    mintTokenMutation.mutate({
      label: cleanLabel,
      ttl_days: preset.ttlDays,
    });
  }

  async function handleCopyMintedToken() {
    if (!mintedToken) return;
    const res = await copyToClipboard(mintedToken.token, {
      label: "Connection token",
    });
    if (res.ok) {
      setCopiedMintedToken(true);
      setTimeout(() => setCopiedMintedToken(false), 2000);
    }
  }

  function handleSelectPresetUrl(url: string) {
    setCustomUrlError(null);
    setSelectedBaseUrl(url);
    setCustomUrlInput(url);
  }

  function handleApplyCustomUrl(e: React.FormEvent) {
    e.preventDefault();
    const res = validateBaseUrlInput(customUrlInput);
    if (!res.ok) {
      setCustomUrlError(res.error);
      return;
    }
    setCustomUrlError(null);
    setSelectedBaseUrl(res.url);
    setCustomUrlInput(res.url);
  }

  async function handleCopy() {
    if (!activeSnippet) return;
    const res = await copyToClipboard(renderedContent, {
      label: activeSnippet.title,
    });
    if (res.ok) {
      setCopiedSnippetId(activeSnippet.id);
      setTimeout(() => {
        setCopiedSnippetId((prev) =>
          prev === activeSnippet.id ? null : prev
        );
      }, 2000);
    }
  }

  function handleRunVerify() {
    if (!data) return;
    const trimmed = localToken.trim();
    verifyMutation.mutate({
      transport: "streamable_http",
      url: data.endpoint_url,
      headers_refs: trimmed ? { Authorization: `Bearer ${trimmed}` } : {},
      timeout_s: 10,
      try_upgrade_streamable_http: false,
    });
  }

  if (snippetsQuery.isLoading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading snippets">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (snippetsQuery.isError) {
    const err = snippetsQuery.error;
    const message =
      err instanceof ApiClientError
        ? err.message
        : "Failed to load client config snippets.";
    return (
      <Card className="border-destructive/40">
        <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{message}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void snippetsQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!data) {
    return null;
  }

  const activeBaseUrl = selectedBaseUrl ?? data.base_url;
  const isLoopbackActive = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(
    activeBaseUrl
  );
  const isPlainHttpRemote =
    /^http:\/\//i.test(activeBaseUrl) &&
    !isLoopbackActive &&
    authStatusQ.data?.lan_mode_enabled === false;
  const hasRemoteCandidate = data.candidate_base_urls.some(
    (c) => (c.kind as string) === "tailscale" || c.kind === "lan_ip"
  );
  const trimmedToken = localToken.trim();
  const selfSetupPrompt = agentPrompts.selfConfigureHarness(
    data.endpoint_url,
    data.agent_display_name,
    Boolean(trimmedToken),
    { isLoopbackUrl: isLoopbackActive }
  );
  const selfSetupPromptWithToken = trimmedToken
    ? agentPrompts.selfConfigureHarness(
        data.endpoint_url,
        data.agent_display_name,
        true,
        { token: trimmedToken, isLoopbackUrl: isLoopbackActive }
      )
    : "";

  return (
    <div className={cn("space-y-5", compact && "space-y-4")}>
      {/* Agent & Endpoint Summary + Live Pulse (hidden on SnippetsPage where top bar already shows device/role) */}
      {!hideContextBar && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Laptop className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{data.machine_display_name}</span>
            <span className="text-muted-foreground">/</span>
            <span className="font-semibold">{data.agent_display_name}</span>
            {data.agent_slug === "lead-researcher" && (
              <Tag>
                Primary (All-in-One)
              </Tag>
            )}
            <Tag className="font-mono">
              {data.client_type}
            </Tag>
            {data.active_token_prefix && (
              <Tag className="font-mono">
                prefix: {data.active_token_prefix}…
              </Tag>
            )}
          </div>

          <div className="flex items-center gap-2">
            {pulseEvent ? (
              <Status tone="success">
                Connected ({pulseEvent.client_name || pulseEvent.transport})
              </Status>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Activity className="h-3.5 w-3.5" />
                Waiting for client handshake…
              </span>
            )}
          </div>
        </div>
      )}

      {/* Step 1 — One-Click Token Minting */}
      <Card>
        <CardHeader className={cn("pb-3", compact && "p-4 pb-2")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <KeyRound className="h-4 w-4" />
              </div>
              <CardTitle className="text-base font-semibold">
                Step 1 — Generate Connection Token
              </CardTitle>
              <InfoTooltip
                title="Bearer Token Security"
                content="Tokens authenticate your AI coding harness against this gateway. Short-lived 1-day tokens are recommended for setup; full plaintext is shown only once and never stored unhashed."
                side="top"
              />
            </div>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-status-healthy" />
              Hashed server-side
            </span>
          </div>
        </CardHeader>
        <CardContent className={cn("space-y-4", compact && "p-4 pt-0")}>
          <form onSubmit={handleMintToken} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(180px,240px)_1fr_auto] lg:items-end">
              <div className="space-y-1.5">
                <label
                  htmlFor={`mint-token-label-${agentId}`}
                  className="text-xs font-medium text-muted-foreground"
                >
                  Token Label
                </label>
                <input
                  id={`mint-token-label-${agentId}`}
                  type="text"
                  value={tokenLabel}
                  onChange={(e) => setTokenLabel(e.target.value)}
                  placeholder="harness-setup"
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  Token Lifetime
                </span>
                <div
                  role="group"
                  aria-label="Token lifetime presets"
                  className="flex flex-wrap gap-1.5"
                >
                  {TOKEN_LIFETIME_PRESETS.map((preset) => {
                    const active = selectedLifetimeId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedLifetimeId(preset.id)}
                        className={cn(
                          "h-9 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          active
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                        )}
                      >
                        {compact ? preset.shortLabel : preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <Button
                type="submit"
                disabled={mintTokenMutation.isPending}
                className="h-9 gap-1.5"
              >
                {mintTokenMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Generating…
                  </>
                ) : (
                  <>
                    <KeyRound className="h-3.5 w-3.5" />
                    Generate Token
                  </>
                )}
              </Button>
            </div>
          </form>

          {mintError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{mintError}</span>
            </div>
          )}

          {mintedToken && (
            <div
              data-testid="minted-token-panel"
              className="space-y-2.5 rounded-lg border border-success-fill/40 bg-success-fill/5 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <CheckCircle2 className="h-4 w-4 text-status-healthy" />
                  <span>Token created — shown once, copy it now</span>
                </div>
                <Tag className="font-mono">
                  {mintedToken.token_record.label}
                </Tag>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <code
                  data-testid="generated-token-value"
                  className="flex-1 overflow-x-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground select-all"
                >
                  {mintedToken.token}
                </code>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleCopyMintedToken()}
                  className="shrink-0 gap-1.5"
                >
                  {copiedMintedToken ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Token
                    </>
                  )}
                </Button>
              </div>

              <p className="text-xs text-muted-foreground">
                {mintedToken.warning ||
                  "Store this token safely — you will not be able to view it again after leaving this page."}{" "}
                It has also been inserted into the manual snippets below in
                local browser memory only.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 2 — Let Your Agent Configure Itself (Recommended) */}
      <Card className="border-primary/30 bg-primary/[0.03]">
        <CardHeader className={cn("pb-3", compact && "p-4 pb-2")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
                <Sparkles className="h-4 w-4" />
              </div>
              <CardTitle className="text-base font-semibold">
                Step 2 — Let Your Agent Configure Itself
              </CardTitle>
              <Tag className="text-primary">
                Recommended
              </Tag>
            </div>
          </div>
        </CardHeader>
        <CardContent className={cn("space-y-3", compact && "p-4 pt-0")}>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Paste this into Claude Code, Codex, Cursor, OpenCode, Gemini CLI, or
            Antigravity on this computer or a remote machine. Your agent will
            configure the MCP server automatically, verify connectivity, and
            follow remote-agent tool rules.
          </p>

          {data.machine_slug === "local" && !isLoopbackActive && (
            <div
              role="status"
              data-testid="remote-on-local-callout"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-warning-fill/40 bg-warning-fill/10 px-3 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2 text-foreground">
                <Info className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                <span>
                  You&apos;re using a remote address on the <strong>Local Workstation</strong> profile. For an independent Kill Switch, CIDR allowlist, and PHI clearance, register a dedicated Remote Device.
                </span>
              </div>
              {inRouter ? (
                <Link
                  to="/clients?newDevice=1"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  Register Remote Device
                </Link>
              ) : (
                <a
                  href="/clients?newDevice=1"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  Register Remote Device
                </a>
              )}
            </div>
          )}

          {data.candidate_base_urls.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Globe className="h-3.5 w-3.5" />
                <span>Target address (updates both Steps 2 &amp; 3):</span>
              </div>
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-label="Step 2 target address presets"
              >
                {data.candidate_base_urls.map((candidate) => {
                  const isSelected = activeBaseUrl === candidate.url;
                  return (
                    <button
                      key={`step2-${candidate.kind}-${candidate.url}`}
                      type="button"
                      onClick={() => handleSelectPresetUrl(candidate.url)}
                      aria-pressed={isSelected}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isSelected
                          ? "border-primary bg-primary/10 font-medium text-primary"
                          : "border-border bg-background text-foreground hover:bg-accent"
                      )}
                    >
                      <span
                        className={cn(
                          "font-medium",
                          isSelected ? "text-primary" : "text-muted-foreground"
                        )}
                      >
                        {candidateKindBadge(candidate.kind)}
                      </span>
                      <span className="font-mono">{candidate.url}</span>
                    </button>
                  );
                })}
              </div>
              {isLoopbackActive && hasRemoteCandidate && (
                <p className="text-xs text-warning">
                  Currently using Localhost — click your Tailscale IP chip above
                  if pasting into an agent on another computer.
                </p>
              )}
              {isPlainHttpRemote && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning-fill/10 px-3 py-2 text-xs text-foreground"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <span>
                    Other computers cannot reach the studio yet. Enable LAN Mode in{" "}
                    <Link
                      to="/settings?tab=network"
                      className="font-medium text-primary underline hover:no-underline"
                    >
                      Settings → Network &amp; Access
                    </Link>
                    .
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {trimmedToken ? (
              <>
                <AgentPromptButton
                  prompt={selfSetupPromptWithToken}
                  label="Copy Prompt + Token (1-Paste)"
                  testId="copy-self-setup-prompt-with-token"
                  variant="secondary"
                />
                <AgentPromptButton
                  prompt={selfSetupPrompt}
                  label="Copy Agent Self-Setup Prompt"
                  testId="copy-self-setup-prompt"
                  variant="outline"
                />
              </>
            ) : (
              <AgentPromptButton
                prompt={selfSetupPrompt}
                label="Copy Agent Self-Setup Prompt"
                testId="copy-self-setup-prompt"
                variant="secondary"
              />
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={verifyMutation.isPending}
              onClick={handleRunVerify}
              data-testid="step2-verify-handshake-btn"
            >
              {verifyMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Verifying…
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  Verify Handshake
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={showPromptPreview}
              onClick={() => setShowPromptPreview((v) => !v)}
            >
              {showPromptPreview ? "Hide preview" : "Preview instructions"}
            </Button>
            {pulseEvent && (
              <Status tone="success">
                Connected ({pulseEvent.client_name || pulseEvent.transport})
              </Status>
            )}
          </div>

          {verifyMutation.data && !manualOpen && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                {verifyMutation.data.ok ? (
                  <Status tone="success">Handshake Passed</Status>
                ) : (
                  <Status tone="danger">Handshake Failed</Status>
                )}
                <span className="text-muted-foreground">
                  {verifyMutation.data.stages
                    .filter((s) => s.status === "passed")
                    .length}
                  /{verifyMutation.data.stages.length} stages passed ·{" "}
                  {Math.round(verifyMutation.data.total_duration_ms)} ms
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setManualOpen(true);
                  setActiveTab("curl");
                }}
                className="font-medium text-primary hover:underline"
              >
                View details
              </button>
            </div>
          )}

          {showPromptPreview && (
            <pre
              data-testid="self-setup-prompt-preview"
              className="max-h-72 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground"
            >
              {selfSetupPrompt}
            </pre>
          )}
        </CardContent>
      </Card>

      {/* Step 3 — Manual Config Snippets (Fallback, collapsed by default) */}
      <Card>
        <CardHeader className={cn("pb-3", compact && "p-4 pb-2")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="toggle-manual-snippets-btn"
              aria-expanded={manualOpen}
              onClick={() => setManualOpen((v) => !v)}
              className="flex flex-wrap items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
            >
              <CardTitle className="text-base font-semibold">
                Step 3 — Manual Config Snippets (Fallback)
              </CardTitle>
              <span className="text-xs font-medium text-muted-foreground">
                {manualOpen ? "▾ Hide" : "▸ Show Cursor, Claude Code, Codex, OpenCode & curl"}
              </span>
            </button>
            <span className="font-mono text-xs text-muted-foreground">
              Endpoint:{" "}
              <strong className="text-foreground">{data.endpoint_url}</strong>
            </span>
          </div>
        </CardHeader>
        {manualOpen && (
        <CardContent className={cn("space-y-4 border-t border-border pt-4", compact && "p-4 pt-3")}>
          {/* Advanced endpoint & token override (collapsed by default — Step 2 controls address & minted token) */}
          <div className="rounded-lg border border-border bg-muted/15">
            <button
              type="button"
              data-testid="toggle-advanced-snippet-options"
              aria-expanded={advancedSnippetOpen}
              onClick={() => setAdvancedSnippetOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>
                Advanced endpoint &amp; token options (Custom URL, Unified vs Explicit route, manual token)
              </span>
              <span>{advancedSnippetOpen ? "▾" : "▸"}</span>
            </button>
            {advancedSnippetOpen && (
              <div className="space-y-4 border-t border-border px-3 py-3">
                <form
                  onSubmit={handleApplyCustomUrl}
                  className="flex flex-col gap-2 sm:flex-row sm:items-center"
                >
                  <input
                    type="url"
                    aria-label="Custom gateway base URL"
                    value={customUrlInput}
                    onChange={(e) => {
                      setCustomUrlInput(e.target.value);
                      if (customUrlError) setCustomUrlError(null);
                    }}
                    placeholder="http://127.0.0.1:8790"
                    className="h-8 flex-1 rounded-md border border-input bg-background px-2.5 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <Button type="submit" variant="outline" size="sm">
                    Apply URL
                  </Button>
                </form>
                {customUrlError && (
                  <p className="text-xs text-destructive" role="alert">
                    {customUrlError}
                  </p>
                )}

                {hasExplicitVariant && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-muted-foreground">
                        Endpoint Route Style
                      </span>
                      <InfoTooltip
                        title="Endpoint Route Styles"
                        content="Unified (/mcp) identifies the device and role automatically from the bearer token. Explicit (/p/device/role/mcp) encodes the route directly in the URL for easier debugging."
                        side="top"
                      />
                    </div>
                    <div
                      className="inline-flex rounded-md border border-border bg-muted/40 p-0.5"
                      role="group"
                      aria-label="Endpoint route style"
                    >
                      <button
                        type="button"
                        onClick={() => setRouteStyle("unified")}
                        aria-pressed={routeStyle === "unified"}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                          routeStyle === "unified"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Unified (<span className="font-mono">/mcp</span>)
                      </button>
                      <button
                        type="button"
                        onClick={() => setRouteStyle("explicit")}
                        aria-pressed={routeStyle === "explicit"}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                          routeStyle === "explicit"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Explicit (
                        <span className="font-mono">
                          /p/{data.machine_slug}/{data.agent_slug}/mcp
                        </span>
                        )
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={`snippet-token-${agentId}`}
                      className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Client Bearer Token (local browser memory only)
                    </label>
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <ShieldCheck className="h-3 w-3 text-status-healthy" />
                      Never sent to /snippets
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id={`snippet-token-${agentId}`}
                      type={showToken ? "text" : "password"}
                      aria-label="Client bearer token"
                      value={localToken}
                      onChange={(e) => setLocalToken(e.target.value)}
                      placeholder="YOUR_ORS_TOKEN"
                      autoComplete="off"
                      spellCheck={false}
                      className="h-8 flex-1 rounded-md border border-input bg-background px-2.5 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={showToken ? "Hide token" : "Show token"}
                      onClick={() => setShowToken((v) => !v)}
                    >
                      {showToken ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    {localToken.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setLocalToken("")}
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Client Tabs */}
          <div className="space-y-3 pt-1">
            <div
              role="tablist" onKeyDown={moveAndSelect}
              aria-label="Client config formats"
              className="flex flex-wrap gap-1.5 border-b border-border pb-2"
            >
              {CLIENT_TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    type="button"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "bg-secondary/60 text-secondary-foreground hover:bg-secondary"
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Claude Desktop Variant Toggle */}
            {activeTab === "claude_desktop" &&
              desktopVariantsAvailable.length > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    Claude Desktop transport mode:
                  </span>
                  <div
                    role="group"
                    aria-label="Claude Desktop transport variant"
                    className="flex flex-wrap gap-1"
                  >
                    {desktopVariantsAvailable.map((item) => {
                      const active = desktopVariant === item.variant;
                      return (
                        <button
                          key={item.variant}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setDesktopVariant(item.variant)}
                          className={cn(
                            "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                            active
                              ? "bg-background text-foreground shadow-xs ring-1 ring-border"
                              : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

            {/* Active Snippet Panel */}
            {activeSnippet && (
              <div className="space-y-3 rounded-lg border border-border bg-muted/15 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileCode2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {activeSnippet.file_path_hint}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Tag className="font-mono uppercase">
                      {activeSnippet.language}
                    </Tag>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleCopy()}
                    >
                      {copiedSnippetId === activeSnippet.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-status-healthy" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                {activeSnippet.notes && (
                  <div className="flex items-start gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{activeSnippet.notes}</span>
                  </div>
                )}

                <CodeBlock
                  content={renderedContent}
                  language={activeSnippet.language}
                  aria-label={`${activeSnippet.title} config snippet`}
                />

                {/* Live Handshake Verify Section on curl tab */}
                {activeTab === "curl" && (
                  <div className="space-y-3 border-t border-border pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Terminal className="h-3.5 w-3.5" />
                        <span>
                          Run a live 4-stage MCP handshake check against{" "}
                          <code className="font-mono text-foreground">
                            {data.endpoint_url}
                          </code>
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={verifyMutation.isPending}
                        onClick={handleRunVerify}
                      >
                        {verifyMutation.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Verifying…
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            Verify Handshake
                          </>
                        )}
                      </Button>
                    </div>

                    {!localToken.trim() && (
                      <p className="text-xs text-muted-foreground">
                        Tip: Generate or paste a valid client token above if
                        your gateway requires Bearer authentication for{" "}
                        <code className="font-mono">/mcp</code>.
                      </p>
                    )}

                    {verifyMutation.isError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      >
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          {verifyMutation.error instanceof ApiClientError
                            ? verifyMutation.error.message
                            : "Live handshake check failed."}
                        </span>
                      </div>
                    )}

                    {verifyMutation.data && (
                      <div className="space-y-2 rounded-md border border-border bg-background p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {verifyMutation.data.ok ? (
                              <Status tone="success">Handshake Passed</Status>
                            ) : (
                              <Status tone="danger">Handshake Failed</Status>
                            )}
                            <span className="font-mono text-xs text-muted-foreground">
                              {verifyMutation.data.transport_tested} ·{" "}
                              {Math.round(verifyMutation.data.total_duration_ms)}{" "}
                              ms
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {verifyMutation.data.stages.map((stage) => (
                            <div
                              key={stage.stage}
                              className="flex items-start justify-between gap-2 rounded border border-border bg-muted/20 px-2.5 py-2 text-xs"
                            >
                              <div className="flex min-w-0 items-start gap-1.5">
                                {stage.status === "passed" ? (
                                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-healthy" />
                                ) : stage.status === "failed" ? (
                                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-failed" />
                                ) : (
                                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <div className="min-w-0">
                                  <div className="font-medium capitalize">
                                    {stage.stage}
                                  </div>
                                  <div className="truncate text-muted-foreground">
                                    {stage.error || stage.summary}
                                  </div>
                                </div>
                              </div>
                              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                {Math.round(stage.duration_ms)}ms
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </CardContent>
        )}
      </Card>
    </div>
  );
}
