import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Laptop,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { api } from "@/lib/api";
import { useSseEvent } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import {
  TokenOneTimeModal,
  type OneTimeTokenPayload,
} from "./TokenOneTimeModal";
import {
  classifyOriginIp,
  formatRelativeTime,
  type ClientTokenDTO,
  type ClientTokenRotateResponse,
  type GlobalClientTokenDTO,
  type GlobalClientTokenListResponse,
} from "./utils";

type StatusFilter = "active" | "all" | "inactive";

const OVERLAP_PRESETS = [
  { value: 0, label: "0 min (immediate revoke)" },
  { value: 15, label: "15 minutes" },
  { value: 60, label: "60 minutes (recommended)" },
  { value: 1440, label: "24 hours (1440 min)" },
];

export interface ConnectedAgentsPanelProps {
  onSelectDeviceRole?: (machineId: string, agentId: string) => void;
  defaultCollapsed?: boolean;
}

export function ConnectedAgentsPanel({
  onSelectDeviceRole,
  defaultCollapsed = false,
}: ConnectedAgentsPanelProps) {
  const queryClient = useQueryClient();

  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [rotatingToken, setRotatingToken] =
    useState<GlobalClientTokenDTO | null>(null);
  const [overlapMinutes, setOverlapMinutes] = useState<number>(60);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [deletingTokenId, setDeletingTokenId] = useState<string | null>(null);
  const [oneTimePayload, setOneTimePayload] =
    useState<OneTimeTokenPayload | null>(null);

  const tokensQuery = useQuery({
    queryKey: ["all-tokens"],
    queryFn: () =>
      api.get<GlobalClientTokenListResponse>("/api/v1/tokens", {
        query: { include_revoked: true },
      }),
  });

  const handleClientConnected = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["all-tokens"] });
    void queryClient.invalidateQueries({ queryKey: ["agents"] });
    void queryClient.invalidateQueries({ queryKey: ["machines"] });
  }, [queryClient]);

  useSseEvent("client.connected", handleClientConnected);

  const invalidateTokenViews = () => {
    void queryClient.invalidateQueries({ queryKey: ["all-tokens"] });
    void queryClient.invalidateQueries({ queryKey: ["agent-tokens"] });
    void queryClient.invalidateQueries({ queryKey: ["agents"] });
    void queryClient.invalidateQueries({ queryKey: ["machines"] });
  };

  const rotateMutation = useMutation({
    mutationFn: ({
      tokenId,
      overlap,
    }: {
      tokenId: string;
      overlap: number;
    }) =>
      api.post<ClientTokenRotateResponse>(
        `/api/v1/tokens/${encodeURIComponent(tokenId)}/rotate`,
        { overlap_minutes: overlap }
      ),
    onSuccess: (res) => {
      invalidateTokenViews();
      setRotatingToken(null);
      setOneTimePayload({
        mode: "rotate",
        token: res.token,
        tokenPrefix: res.new_token_record.token_prefix,
        label: res.new_token_record.label,
        warning: res.warning,
        overlapMinutes: res.overlap_minutes,
        previousTokenValidUntil: res.previous_token_valid_until,
      });
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to rotate token",
        "destructive"
      );
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (tokenId: string) =>
      api.post<ClientTokenDTO>(
        `/api/v1/tokens/${encodeURIComponent(tokenId)}/revoke`
      ),
    onSuccess: () => {
      invalidateTokenViews();
      setRevokingTokenId(null);
      pushToast("Token revoked");
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to revoke token",
        "destructive"
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (tokenId: string) =>
      api.delete<{ id: string; deleted: boolean }>(
        `/api/v1/tokens/${encodeURIComponent(tokenId)}`
      ),
    onSuccess: () => {
      invalidateTokenViews();
      setDeletingTokenId(null);
      pushToast("Token deleted");
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to delete token",
        "destructive"
      );
    },
  });

  const allItems = useMemo(
    () => (Array.isArray(tokensQuery.data?.items) ? tokensQuery.data.items : []),
    [tokensQuery.data?.items]
  );

  const counts = useMemo(() => {
    const active =
      typeof tokensQuery.data?.active_count === "number"
        ? tokensQuery.data.active_count
        : allItems.filter((t) => t.status === "active").length;
    const revoked =
      typeof tokensQuery.data?.revoked_count === "number"
        ? tokensQuery.data.revoked_count
        : allItems.filter((t) => t.status === "revoked").length;
    const expired =
      typeof tokensQuery.data?.expired_count === "number"
        ? tokensQuery.data.expired_count
        : allItems.filter((t) => t.status === "expired").length;
    const total =
      typeof tokensQuery.data?.total === "number"
        ? tokensQuery.data.total
        : allItems.length;
    return {
      active,
      inactive: revoked + expired,
      total,
    };
  }, [allItems, tokensQuery.data]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allItems.filter((tok) => {
      if (statusFilter === "active" && tok.status !== "active") return false;
      if (statusFilter === "inactive" && tok.status === "active") return false;
      if (!q) return true;
      const haystack = [
        tok.label,
        tok.token_prefix,
        tok.machine_display_name,
        tok.machine_slug,
        tok.agent_display_name,
        tok.agent_slug,
        tok.last_ip ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [allItems, searchQuery, statusFilter]);

  return (
    <Card data-testid="connected-agents-panel">
      <CardHeader className={cn("pb-3", collapsed && "pb-3")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={
                collapsed
                  ? "Expand configured agent connections"
                  : "Collapse configured agent connections"
              }
              onClick={() => setCollapsed((v) => !v)}
              className="inline-flex items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {collapsed ? (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              )}
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <KeyRound className="h-4 w-4" />
              </div>
              <CardTitle className="text-base font-semibold">
                Configured Agent Connections
              </CardTitle>
            </button>
            <InfoTooltip
              title="Individual Revocation vs Device Kill Switch"
              content={
                <>
                  Every agent connection uses its own scoped bearer token. Use{" "}
                  <strong className="text-popover-foreground">Revoke</strong> to
                  immediately disconnect one harness without affecting others. To
                  shut off an entire computer at once, register it as a separate
                  Client Device and use its Kill Switch in Access &amp; Roles.
                </>
              }
              side="top"
            />
            <Badge
              variant={counts.active > 0 ? "healthy" : "secondary"}
              className="px-2 py-0 text-[11px]"
            >
              {counts.active} active
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Filter agent connections by status"
              className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === "active"}
                onClick={() => setStatusFilter("active")}
                className={cn(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  statusFilter === "active"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Active ({counts.active})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === "all"}
                onClick={() => setStatusFilter("all")}
                className={cn(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  statusFilter === "all"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                All ({counts.total})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === "inactive"}
                onClick={() => setStatusFilter("inactive")}
                className={cn(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  statusFilter === "inactive"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Revoked / Expired ({counts.inactive})
              </button>
            </div>

            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-8 w-8"
              aria-label="Refresh configured agent connections"
              title="Refresh connections"
              disabled={tokensQuery.isFetching}
              onClick={() => void tokensQuery.refetch()}
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  tokensQuery.isFetching && "animate-spin"
                )}
              />
            </Button>
          </div>
        </div>
      </CardHeader>

      {!collapsed && (
        <CardContent className="space-y-3 pt-0">
          {counts.total > 3 && (
            <div className="relative max-w-sm">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="search"
                aria-label="Search configured agent connections"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by label, prefix, device, or IP…"
                className="h-8 w-full rounded-md border border-input bg-background pl-8 pr-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          )}

          {rotatingToken && (
            <div
              role="region"
              aria-label="Rotate connection token options"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-accent/40 p-3"
            >
              <div className="space-y-0.5">
                <p className="text-xs font-medium">
                  Rotate{" "}
                  <span className="font-semibold">{rotatingToken.label}</span> (
                  <code className="font-mono text-[11px]">
                    {rotatingToken.token_prefix}
                  </code>
                  )
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Choose how long the previous token remains valid while you
                  update the client.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="global-rotate-overlap-select"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Overlap
                </label>
                <select
                  id="global-rotate-overlap-select"
                  aria-label="Overlap minutes for rotation"
                  value={overlapMinutes}
                  onChange={(e) => setOverlapMinutes(Number(e.target.value))}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {OVERLAP_PRESETS.map((preset) => (
                    <option key={preset.value} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setRotatingToken(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={rotateMutation.isPending}
                  onClick={() =>
                    rotateMutation.mutate({
                      tokenId: rotatingToken.id,
                      overlap: overlapMinutes,
                    })
                  }
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {rotateMutation.isPending
                    ? "Rotating..."
                    : "Confirm Rotate"}
                </Button>
              </div>
            </div>
          )}

          {tokensQuery.isLoading ? (
            <div className="space-y-2" aria-busy="true">
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
            </div>
          ) : tokensQuery.isError ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>
                  {tokensQuery.error instanceof Error
                    ? tokensQuery.error.message
                    : "Failed to load configured agent connections."}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void tokensQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border py-7 text-center">
              <KeyRound className="h-5 w-5 text-muted-foreground" />
              <p className="text-sm font-medium">
                {statusFilter === "active"
                  ? "No active agent connections"
                  : statusFilter === "inactive"
                    ? "No revoked or expired tokens"
                    : "No matching agent connections"}
              </p>
              <p className="max-w-md text-xs text-muted-foreground">
                {statusFilter === "active"
                  ? "Generate a token below to connect Claude Code, Codex, Cursor, OpenCode, or Antigravity."
                  : "Try switching status filters or clearing your search."}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3.5 py-2.5 font-medium">
                      Connection / Label
                    </th>
                    <th className="px-3.5 py-2.5 font-medium">
                      Device &amp; Role
                    </th>
                    <th className="px-3.5 py-2.5 font-medium">
                      Last Activity &amp; Origin
                    </th>
                    <th className="px-3.5 py-2.5 font-medium">Status</th>
                    <th className="px-3.5 py-2.5 text-right font-medium">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredItems.map((tok) => {
                    const origin = classifyOriginIp(tok.last_ip);
                    const isRemoteOnLocal =
                      tok.machine_slug === "local" && Boolean(origin?.isRemote);
                    const isConfirmingRevoke = revokingTokenId === tok.id;
                    const isConfirmingDelete = deletingTokenId === tok.id;
                    const statusVariant =
                      tok.status === "active"
                        ? "healthy"
                        : tok.status === "expired"
                          ? "degraded"
                          : "failed";

                    return (
                      <tr key={tok.id} className="hover:bg-muted/20">
                        <td className="px-3.5 py-2.5 align-top">
                          <div className="text-xs font-semibold text-foreground">
                            {tok.label}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <code className="font-mono">{tok.token_prefix}</code>
                            <span title={tok.created_at}>
                              · created {formatRelativeTime(tok.created_at)}
                            </span>
                            {tok.expires_at && tok.status === "active" && (
                              <span title={tok.expires_at}>
                                · expires{" "}
                                {new Date(tok.expires_at).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-3.5 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <Laptop className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            {onSelectDeviceRole ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectDeviceRole(tok.machine_id, tok.agent_id)
                                }
                                className="rounded text-left font-medium text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                {tok.machine_display_name} /{" "}
                                {tok.agent_display_name}
                              </button>
                            ) : (
                              <span className="font-medium text-foreground">
                                {tok.machine_display_name} /{" "}
                                {tok.agent_display_name}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {!tok.machine_enabled && (
                              <Badge
                                variant="failed"
                                className="px-1.5 py-0 text-[10px]"
                              >
                                Device Killed
                              </Badge>
                            )}
                            {!tok.agent_enabled && (
                              <Badge
                                variant="failed"
                                className="px-1.5 py-0 text-[10px]"
                              >
                                Role Disabled
                              </Badge>
                            )}
                            {isRemoteOnLocal && (
                              <span className="inline-flex items-center gap-1">
                                <Badge
                                  variant="degraded"
                                  className="px-1.5 py-0 text-[10px]"
                                >
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                  Remote IP on Local profile
                                </Badge>
                                <InfoTooltip
                                  title="Shared Local Device Profile"
                                  content="This token is connecting from a remote IP while attached to Local Workstation. Register a separate remote device to give it its own Kill Switch, CIDR allowlist, and remote-execution safety gates."
                                  side="top"
                                />
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-3.5 py-2.5 align-top text-xs">
                          <div
                            className="font-medium text-foreground"
                            title={tok.last_used_at ?? undefined}
                          >
                            {formatRelativeTime(tok.last_used_at)}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            {tok.last_ip ? (
                              <>
                                <code className="font-mono">{tok.last_ip}</code>
                                {origin && (
                                  <Badge
                                    variant={
                                      origin.label === "Tailscale"
                                        ? "healthy"
                                        : "outline"
                                    }
                                    className="px-1.5 py-0 text-[10px]"
                                  >
                                    {origin.label}
                                  </Badge>
                                )}
                              </>
                            ) : (
                              <span>No IP recorded</span>
                            )}
                            {tok.call_count > 0 && (
                              <span>
                                · {tok.call_count}{" "}
                                {tok.call_count === 1 ? "call" : "calls"}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-3.5 py-2.5 align-top">
                          <Badge
                            variant={statusVariant}
                            className="px-2 py-0 text-[11px] capitalize"
                          >
                            {tok.status}
                          </Badge>
                        </td>

                        <td className="px-3.5 py-2.5 text-right align-top">
                          {tok.status === "active" ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs"
                                aria-label={`Rotate token ${tok.label}`}
                                onClick={() => {
                                  setRevokingTokenId(null);
                                  setDeletingTokenId(null);
                                  setOverlapMinutes(60);
                                  setRotatingToken(tok);
                                }}
                              >
                                <RefreshCw className="h-3 w-3" />
                                Rotate
                              </Button>
                              {isConfirmingRevoke ? (
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="destructive"
                                    className="h-7 px-2 text-xs"
                                    disabled={revokeMutation.isPending}
                                    onClick={() =>
                                      revokeMutation.mutate(tok.id)
                                    }
                                  >
                                    Confirm Revoke
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 px-2 text-xs"
                                    onClick={() => setRevokingTokenId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                  aria-label={`Revoke token ${tok.label}`}
                                  onClick={() => {
                                    setRotatingToken(null);
                                    setDeletingTokenId(null);
                                    setRevokingTokenId(tok.id);
                                  }}
                                >
                                  <Ban className="h-3 w-3" />
                                  Revoke
                                </Button>
                              )}
                            </div>
                          ) : isConfirmingDelete ? (
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                className="h-7 px-2 text-xs"
                                disabled={deleteMutation.isPending}
                                onClick={() => deleteMutation.mutate(tok.id)}
                              >
                                Confirm Delete
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs"
                                onClick={() => setDeletingTokenId(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                              aria-label={`Delete token ${tok.label}`}
                              onClick={() => {
                                setRotatingToken(null);
                                setRevokingTokenId(null);
                                setDeletingTokenId(tok.id);
                              }}
                            >
                              <Trash2 className="h-3 w-3" />
                              Delete
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      )}

      <TokenOneTimeModal
        payload={oneTimePayload}
        onClose={() => setOneTimePayload(null)}
      />
    </Card>
  );
}
