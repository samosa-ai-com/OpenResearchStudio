import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Copy, Plus, RotateCw, Server, ShieldAlert } from "lucide-react";
import { api } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { RemovableChip, Status, Tag } from "@/components/ui/status";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import {
  formatErrorMessage,
  type SettingsPatchRequest,
  type SettingsResponseDTO,
} from "./utils";

interface StringListEditorProps {
  id: string;
  label: string;
  placeholder: string;
  items: string[];
  onChange: (next: string[]) => void;
}

function StringListEditor({
  id,
  label,
  placeholder,
  items,
  onChange,
}: StringListEditorProps) {
  const [draft, setDraft] = useState("");

  const addItem = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!items.includes(trimmed)) {
      onChange([...items, trimmed]);
    }
    setDraft("");
  };

  return (
    <div className="space-y-2">
      <label
        htmlFor={id}
        className="text-xs font-medium text-muted-foreground"
      >
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addItem();
            }
          }}
          placeholder={placeholder}
          className="h-8 flex-1 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <Button type="button" variant="outline" size="sm" onClick={addItem}>
          <Plus className="h-3.5 w-3.5" />
          Add
        </Button>
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">None configured.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <RemovableChip
              key={item}
              className="font-mono"
              removeLabel={`Remove ${item}`}
              onRemove={() => onChange(items.filter((x) => x !== item))}
            >
              {item}
            </RemovableChip>
          ))}
        </div>
      )}
    </div>
  );
}

function formatConfigSource(source?: "cli" | "env" | "saved_db" | "default"): string {
  switch (source) {
    case "cli":
      return "CLI / Service flag";
    case "env":
      return "Environment";
    case "saved_db":
      return "Saved Settings";
    default:
      return "Default";
  }
}

export function GatewaySettingsSection() {
  const queryClient = useQueryClient();

  const [bindHost, setBindHost] = useState("127.0.0.1");
  const [bindPort, setBindPort] = useState("8790");
  const [lanMode, setLanMode] = useState(false);
  const [allowedHosts, setAllowedHosts] = useState<string[]>([]);
  const [allowedOrigins, setAllowedOrigins] = useState<string[]>([]);
  const [tlsEnabled, setTlsEnabled] = useState(false);
  const [tlsCertPath, setTlsCertPath] = useState("");
  const [tlsKeyPath, setTlsKeyPath] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [allowlistsOpen, setAllowlistsOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.get<SettingsResponseDTO>("/api/v1/settings"),
  });

  useEffect(() => {
    const data = settingsQuery.data;
    if (!data) return;
    setBindHost(data.bind_host);
    setBindPort(String(data.bind_port));
    setLanMode(data.lan_mode_enabled);
    setAllowedHosts(data.allowed_hosts);
    setAllowedOrigins(data.allowed_origins);
    setTlsEnabled(data.tls_enabled);
    setTlsCertPath(data.tls_cert_path ?? "");
    setTlsKeyPath(data.tls_key_path ?? "");
  }, [settingsQuery.data]);

  const patchMutation = useMutation({
    mutationFn: (payload: SettingsPatchRequest) =>
      api.patch<SettingsResponseDTO>("/api/v1/settings", payload),
    onSuccess: (updated) => {
      setSaveError(null);
      setSavedAt(new Date().toLocaleTimeString());
      queryClient.setQueryData(["settings"], updated);
      pushToast(
        updated.network_info.restart_required
          ? "Settings saved (gateway restart required)"
          : "Gateway settings saved"
      );
    },
    onError: (err) => {
      setSaveError(formatErrorMessage(err, "Failed to save settings."));
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPort = Number.parseInt(bindPort, 10);
    if (!Number.isFinite(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setSaveError("Bind port must be an integer between 1 and 65535.");
      return;
    }
    const isRemoteBrowser = !/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(
      window.location.hostname
    );
    if (settingsQuery.data?.lan_mode_enabled && !lanMode && isRemoteBrowser) {
      const ok = await askToConfirm({
        title: "Close the studio for other devices?",
        body: "You are connected from another device right now. Turning off LAN mode will cut off this page after restart.",
        confirmLabel: "Turn off LAN mode",
        danger: true,
      });
      if (!ok) return;
    }
    setSaveError(null);
    patchMutation.mutate({
      bind_host: bindHost.trim(),
      bind_port: parsedPort,
      lan_mode_enabled: lanMode,
      allowed_hosts: allowedHosts,
      allowed_origins: allowedOrigins,
      tls_enabled: tlsEnabled,
      tls_cert_path: tlsCertPath.trim() || null,
      tls_key_path: tlsKeyPath.trim() || null,
    });
  };

  const restartRequired =
    settingsQuery.data?.network_info.restart_required ?? false;
  const netInfo = settingsQuery.data?.network_info;
  const effectiveLanMode =
    netInfo?.effective_lan_mode ??
    (netInfo
      ? !/^(127\.0\.0\.1|localhost|::1|\[::1\])$/i.test(netInfo.effective_bind_host)
      : false);
  const hasSavedLiveMismatch = Boolean(
    settingsQuery.data &&
      netInfo &&
      (settingsQuery.data.bind_host !== netInfo.effective_bind_host ||
        settingsQuery.data.bind_port !== netInfo.effective_bind_port ||
        settingsQuery.data.lan_mode_enabled !== effectiveLanMode)
  );
  const handleCopyUrl = (url: string) => {
    void copyToClipboard(url, { silent: true }).then((res) => {
      if (res.ok) {
        setCopiedUrl(url);
        pushToast(`Copied ${url}`);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 1500);
      } else {
        pushToast("Failed to copy URL", "destructive");
      }
    });
  };
  const handleMatchSavedToLive = () => {
    if (!netInfo) return;
    if (effectiveLanMode && !netInfo.password_set) {
      setSaveError("Set an Admin Password in Security before saving LAN Mode.");
      return;
    }
    setSaveError(null);
    patchMutation.mutate({
      bind_host: netInfo.effective_bind_host,
      bind_port: netInfo.effective_bind_port,
      lan_mode_enabled: effectiveLanMode,
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary text-foreground">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">
                  Network, Hosts &amp; TLS Settings
                </CardTitle>
                <InfoTooltip
                  title="Loopback vs LAN / Tailscale Access"
                  content="Keep Bind Host at 127.0.0.1 for local-only use. Switch to 0.0.0.0 (with Admin Password enabled) when connecting from another device over LAN or Tailscale. Allowed Hosts and Origins protect against DNS rebinding and cross-origin requests."
                  side="top"
                />
                {restartRequired && (
                  <Status tone="warning">
                    <RotateCw className="h-3 w-3" />
                    Restart required
                  </Status>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Configure gateway bind address, LAN access, host/origin
                allowlists, and TLS certificates.
              </p>
            </div>
          </div>

          {settingsQuery.data && (
            <span className="font-mono text-xs text-muted-foreground">
              Active:{" "}
              {settingsQuery.data.network_info.effective_scheme}://
              {settingsQuery.data.network_info.effective_bind_host}:
              {settingsQuery.data.network_info.effective_bind_port}
            </span>
          )}
        </div>
      </CardHeader>

      <CardContent>
        {settingsQuery.isLoading ? (
          <div className="space-y-2" aria-label="Loading settings">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : settingsQuery.isError ? (
          <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                {formatErrorMessage(
                  settingsQuery.error,
                  "Failed to load settings."
                )}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void settingsQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            {netInfo && (
              <div
                data-testid="live-gateway-state-panel"
                className="space-y-3 rounded-lg border border-border bg-muted/25 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Live Running Gateway State
                    </span>
                    <Status tone={effectiveLanMode ? "success" : "neutral"}>
                      {effectiveLanMode ? "LAN / Tailscale reachable" : "This computer only"}
                    </Status>
                    <Tag>Source: {formatConfigSource(netInfo.bind_host_source)}</Tag>
                    {netInfo.bind_port_source &&
                      netInfo.bind_port_source !== netInfo.bind_host_source && (
                        <Tag>Port: {formatConfigSource(netInfo.bind_port_source)}</Tag>
                      )}
                  </div>
                  <code className="rounded border border-border bg-background px-2 py-0.5 font-mono text-xs text-foreground">
                    {netInfo.effective_scheme}://{netInfo.effective_bind_host}:{netInfo.effective_bind_port}
                  </code>
                </div>

                {netInfo.candidate_urls.length > 0 && (() => {
                  const displayedCandidates = effectiveLanMode
                    ? netInfo.candidate_urls
                    : netInfo.candidate_urls.filter((c) => c.kind === "loopback");
                  if (displayedCandidates.length === 0) return null;
                  return (
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-muted-foreground">
                      Reachable URLs (click to copy)
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {displayedCandidates.map((cand) => {
                        const isCopied = copiedUrl === cand.url;
                        return (
                          <button
                            key={cand.url}
                            type="button"
                            onClick={() => handleCopyUrl(cand.url)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs transition-colors hover:border-primary/50 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            title={`Copy ${cand.url}`}
                          >
                            <span className="font-medium text-muted-foreground">
                              {cand.kind === "tailscale"
                                ? "Tailscale"
                                : cand.kind === "lan_ip"
                                  ? "LAN"
                                  : cand.kind === "mdns"
                                    ? "mDNS"
                                    : cand.kind === "https"
                                      ? "HTTPS"
                                      : "Local"}
                            </span>
                            <code className="font-mono text-foreground">{cand.url}</code>
                            {isCopied ? (
                              <Check className="h-3 w-3 text-success" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  );
                })()}

                {hasSavedLiveMismatch && settingsQuery.data && (
                  <div
                    role="status"
                    data-testid="gateway-mismatch-banner"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning-fill/40 bg-warning-fill/10 px-3 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                      <div className="space-y-0.5">
                        <p className="font-semibold text-foreground">
                          Saved settings differ from the live running gateway
                        </p>
                        <p className="text-muted-foreground">
                          Saved DB: <code className="font-mono">{settingsQuery.data.bind_host}:{settingsQuery.data.bind_port}</code>{" "}
                          ({settingsQuery.data.lan_mode_enabled ? "LAN on" : "LAN off"}) · Live:{" "}
                          <code className="font-mono">{netInfo.effective_bind_host}:{netInfo.effective_bind_port}</code>{" "}
                          ({effectiveLanMode ? "LAN on" : "LAN off"}). Startup flags/environment override saved defaults until matched or restarted.
                        </p>
                        {effectiveLanMode && !netInfo.password_set && (
                          <p className="text-warning">
                            Set an Admin Password in{" "}
                            <Link
                              to="/settings?tab=security"
                              className="font-semibold underline underline-offset-2 hover:text-foreground"
                            >
                              Security
                            </Link>{" "}
                            first to save LAN Mode.
                          </p>
                        )}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 text-xs"
                      disabled={
                        patchMutation.isPending ||
                        (effectiveLanMode && !netInfo.password_set)
                      }
                      onClick={handleMatchSavedToLive}
                      data-testid="match-saved-to-live-btn"
                    >
                      Match Saved Settings to Live State
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1">
                <label
                  htmlFor="settings-bind-host"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Bind Host
                </label>
                <input
                  id="settings-bind-host"
                  type="text"
                  value={bindHost}
                  onChange={(e) => setBindHost(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-background px-3 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="settings-bind-port"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Bind Port
                </label>
                <input
                  id="settings-bind-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={bindPort}
                  onChange={(e) => setBindPort(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-background px-3 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={lanMode}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setLanMode(next);
                      if (next && bindHost === "127.0.0.1") {
                        setBindHost("0.0.0.0");
                      }
                    }}
                    className="rounded border-border"
                  />
                  LAN Mode Enabled
                </label>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-border bg-muted/15">
              <button
                type="button"
                aria-expanded={allowlistsOpen}
                onClick={() => setAllowlistsOpen((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-foreground hover:bg-muted/30"
              >
                <span>
                  {allowlistsOpen ? "▾" : "▸"} Advanced Host &amp; Origin Allowlists
                </span>
                <span className="font-mono text-muted-foreground">
                  {allowedHosts.length} hosts · {allowedOrigins.length} origins
                </span>
              </button>
              {allowlistsOpen && (
                <div className="grid grid-cols-1 gap-4 border-t border-border p-4 lg:grid-cols-2">
                  <StringListEditor
                    id="allowed-hosts-input"
                    label="Allowed Hosts"
                    placeholder="gateway.local or 192.168.1.10"
                    items={allowedHosts}
                    onChange={setAllowedHosts}
                  />
                  <StringListEditor
                    id="allowed-origins-input"
                    label="Allowed Origins"
                    placeholder="http://192.168.1.10:8790"
                    items={allowedOrigins}
                    onChange={setAllowedOrigins}
                  />
                </div>
              )}
            </div>

            <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={tlsEnabled}
                  onChange={(e) => setTlsEnabled(e.target.checked)}
                  className="rounded border-border"
                />
                Enable TLS (HTTPS)
              </label>

              {tlsEnabled && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="settings-tls-cert"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      TLS Certificate Path
                    </label>
                    <input
                      id="settings-tls-cert"
                      type="text"
                      value={tlsCertPath}
                      onChange={(e) => setTlsCertPath(e.target.value)}
                      placeholder="/etc/ssl/certs/ors.pem"
                      className="h-9 w-full rounded-md border border-border bg-background px-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="settings-tls-key"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      TLS Private Key Path
                    </label>
                    <input
                      id="settings-tls-key"
                      type="text"
                      value={tlsKeyPath}
                      onChange={(e) => setTlsKeyPath(e.target.value)}
                      placeholder="/etc/ssl/private/ors.key"
                      className="h-9 w-full rounded-md border border-border bg-background px-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                </div>
              )}
            </div>

            {saveError && (
              <p role="alert" className="text-xs text-destructive">
                {saveError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" size="sm" disabled={patchMutation.isPending}>
                {patchMutation.isPending ? "Saving…" : "Save Settings"}
              </Button>
              {savedAt && !patchMutation.isPending && (
                <span className="text-xs text-muted-foreground">
                  Saved at {savedAt}
                </span>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
