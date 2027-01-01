import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Laptop,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { McpPresetDTO } from "@/features/servers/RecommendedMcpGallery";
import { studioApi } from "@/features/studio/studioApi";
import { ApiClientError, api } from "@/lib/api";
import { plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { pushToast } from "@/components/ui/toast";
import type { AuthStatusResponse, SettingsResponseDTO } from "../types";
import { Input, Label } from "../ui";

interface Step4NetworkAndToolsProps {
  settings: SettingsResponseDTO;
  authStatus: AuthStatusResponse | null;
  onSettingsUpdated: (next: SettingsResponseDTO) => void;
  onPasswordSet: () => void;
  onBack: () => void;
  onFinish: () => Promise<void>;
  finishing: boolean;
}

export function Step4NetworkAndTools({
  settings,
  authStatus,
  onSettingsUpdated,
  onPasswordSet,
  onBack,
  onFinish,
  finishing,
}: Step4NetworkAndToolsProps) {
  const [tab, setTab] = useState<"network" | "mcps">("network");

  // Network & security state
  const [mode, setMode] = useState<"local" | "lan">(
    settings.lan_mode_enabled ? "lan" : "local"
  );
  const passwordAlreadySet = Boolean(
    authStatus?.password_set ?? settings.network_info.password_set
  );
  const [changePassword, setChangePassword] = useState(!passwordAlreadySet);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savingNetwork, setSavingNetwork] = useState(false);

  // Curated MCP presets state
  const [presets, setPresets] = useState<McpPresetDTO[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installingEssentials, setInstallingEssentials] = useState(false);

  const loadPresets = async () => {
    setLoadingPresets(true);
    try {
      const res = await studioApi.get<{ presets: McpPresetDTO[]; total: number }>(
        "/mcp-presets"
      );
      setPresets(res.presets ?? []);
    } catch {
      // Non-fatal: link to /servers remains available.
    } finally {
      setLoadingPresets(false);
    }
  };

  useEffect(() => {
    if (tab === "mcps" && presets.length === 0) {
      void loadPresets();
    }
  }, [tab, presets.length]);

  const tlsEnabled =
    settings.tls_enabled || settings.network_info.effective_scheme === "https";
  const candidateUrls = settings.network_info.candidate_urls ?? [];
  const lanCandidates = candidateUrls.filter((c) => c.kind !== "loopback");

  const saveNetworkIfValid = async (): Promise<boolean> => {
    setValidationError(null);

    const isLan = mode === "lan";
    const needsPassword = isLan && (!passwordAlreadySet || changePassword);

    if (needsPassword) {
      if (newPassword.trim().length < 8) {
        setValidationError(
          "An admin password of at least 8 characters is required when LAN mode is enabled."
        );
        return false;
      }
      if (newPassword !== confirmPassword) {
        setValidationError("Password confirmation does not match.");
        return false;
      }
    }

    setSavingNetwork(true);
    try {
      if (needsPassword) {
        await api.post("/api/v1/auth/password", {
          new_password: newPassword,
          revoke_other_sessions: true,
        });
        onPasswordSet();
        pushToast("Admin password saved");
      }

      const updated = await api.patch<SettingsResponseDTO>("/api/v1/settings", {
        lan_mode_enabled: isLan,
        bind_host: isLan ? "0.0.0.0" : "127.0.0.1",
      });
      onSettingsUpdated(updated);
      pushToast(isLan ? "LAN mode saved" : "Local-only mode saved");
      return true;
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : "Failed to save network configuration.";
      setValidationError(message);
      pushToast(message, "destructive");
      return false;
    } finally {
      setSavingNetwork(false);
    }
  };

  const handleSaveNetwork = async (e: FormEvent) => {
    e.preventDefault();
    await saveNetworkIfValid();
  };

  const handleFinishAtomic = async () => {
    const isLan = mode === "lan";
    const networkDirty =
      isLan !== settings.lan_mode_enabled ||
      (isLan && (!passwordAlreadySet || newPassword.length > 0));
    if (networkDirty) {
      const saved = await saveNetworkIfValid();
      if (!saved) {
        setTab("network");
        return;
      }
    }
    await onFinish();
  };

  const handleInstallEssentials = async () => {
    setInstallingEssentials(true);
    try {
      const res = await studioApi.post<{ total: number }>(
        "/mcp-presets/install-essentials",
        {}
      );
      pushToast(`Installed ${plural(res.total, "essential research MCP tool")}`);
      await loadPresets();
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Could not install essential presets.",
        "destructive"
      );
    } finally {
      setInstallingEssentials(false);
    }
  };

  const handleInstallOne = async (preset: McpPresetDTO) => {
    setInstallingId(preset.id);
    try {
      await studioApi.post(`/mcp-presets/${preset.id}/install`, {});
      pushToast(`Installed ${preset.display_name}`);
      await loadPresets();
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : `Could not install ${preset.display_name}.`,
        "destructive"
      );
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <Card>
      <CardHeader className="border-b border-border/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-lg">
              Step 4 — Network Access &amp; Research MCPs (Optional)
            </CardTitle>
            <CardDescription className="mt-1">
              For single-computer use you can click Finish Setup right away. Expand
              access to LAN/Tailscale or install curated upstream research tools below.
            </CardDescription>
          </div>
          <Status tone={tlsEnabled ? "success" : "warning"} data-testid="tls-badge">
            {tlsEnabled ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5" />
                TLS enabled (HTTPS)
              </>
            ) : (
              <>
                <ShieldAlert className="h-3.5 w-3.5" />
                Plain HTTP (No TLS)
              </>
            )}
          </Status>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        <div
          role="tablist" onKeyDown={moveAndSelect}
          aria-label="Optional settings tabs"
          className="inline-flex rounded-lg border border-border bg-muted p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "network"}
            tabIndex={tab === "network" ? 0 : -1}
            onClick={() => setTab("network")}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              tab === "network"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Globe className="h-3.5 w-3.5" />
            Network &amp; Admin Security
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "mcps"}
            tabIndex={tab === "mcps" ? 0 : -1}
            onClick={() => setTab("mcps")}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              tab === "mcps"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Wrench className="h-3.5 w-3.5" />
            Research MCP Presets
          </button>
        </div>

        {tab === "network" ? (
          <form onSubmit={handleSaveNetwork} className="space-y-5" noValidate>
            <div
              role="radiogroup" onKeyDown={moveAndSelect}
              aria-label="Network exposure mode"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              <button
                type="button"
                role="radio"
                aria-checked={mode === "local"}
                tabIndex={mode === "local" ? 0 : -1}
                onClick={() => {
                  setMode("local");
                  setValidationError(null);
                }}
                className={cn(
                  "flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors",
                  mode === "local"
                    ? "border-primary bg-accent/50"
                    : "border-border bg-card hover:bg-muted/50"
                )}
              >
                <div className="flex w-full items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Laptop className="h-4 w-4 text-primary" />
                    Local only (Default)
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    127.0.0.1:{settings.bind_port}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Loopback-only binding. Only agents on this machine can connect; no
                  admin password needed.
                </p>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={mode === "lan"}
                tabIndex={mode === "lan" ? 0 : -1}
                onClick={() => {
                  setMode("lan");
                  setValidationError(null);
                }}
                className={cn(
                  "flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors",
                  mode === "lan"
                    ? "border-primary bg-accent/50"
                    : "border-border bg-card hover:bg-muted/50"
                )}
              >
                <div className="flex w-full items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Globe className="h-4 w-4 text-primary" />
                    LAN / Tailscale (All interfaces)
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    0.0.0.0:{settings.bind_port}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Allow other machines on your LAN or Tailscale network to connect.
                  Requires an admin password.
                </p>
              </button>
            </div>

            {mode === "lan" && !tlsEnabled && (
              <div className="rounded-md border border-warning-fill/30 bg-warning-fill/10 px-3.5 py-2.5 text-xs text-foreground">
                <span className="font-medium">Honest TLS status:</span> Serving plain{" "}
                <span className="font-mono">http://</span>. Use Tailscale or a reverse
                proxy with TLS before exposing over untrusted networks.
              </div>
            )}

            {mode === "lan" && (
              <div className="space-y-4 rounded-lg border border-border bg-muted/30 p-4">
                {lanCandidates.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Detected Candidate URLs
                    </h4>
                    <ul className="space-y-1.5">
                      {lanCandidates.map((candidate) => (
                        <li
                          key={candidate.url}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <Tag className="font-mono">
                              {candidate.kind}
                            </Tag>
                            <span className="font-medium">{candidate.label}</span>
                          </div>
                          <code className="font-mono text-xs text-primary">
                            {candidate.url}
                          </code>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="space-y-3 border-t border-border/60 pt-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Lock className="h-4 w-4 text-primary" />
                      <span className="text-sm font-medium">
                        Admin Password{" "}
                        {passwordAlreadySet ? "(Configured)" : "(Required for LAN)"}
                      </span>
                    </div>
                    {passwordAlreadySet && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setChangePassword((prev) => !prev)}
                      >
                        {changePassword ? "Keep existing" : "Change password"}
                      </Button>
                    )}
                  </div>

                  {(!passwordAlreadySet || changePassword) && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="wizard-admin-password">
                          Admin password (min 8 characters)
                        </Label>
                        <Input
                          id="wizard-admin-password"
                          type="password"
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="At least 8 characters"
                          required={!passwordAlreadySet}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="wizard-admin-password-confirm">
                          Confirm admin password
                        </Label>
                        <Input
                          id="wizard-admin-password-confirm"
                          type="password"
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter password"
                          required={!passwordAlreadySet}
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {validationError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
              >
                {validationError}
              </div>
            )}

            <div className="flex justify-end">
              <Button type="submit" variant="secondary" disabled={savingNetwork}>
                {savingNetwork ? "Saving…" : "Save Network Settings"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3.5">
              <div>
                <h4 className="text-sm font-medium">Curated Research &amp; Data MCPs</h4>
                <p className="text-xs text-muted-foreground">
                  Optional external tools bridged through OpenResearchStudio. Core
                  literature, PDF, dataset, and gate tools are already built in.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={installingEssentials}
                onClick={() => void handleInstallEssentials()}
              >
                {installingEssentials ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Install Essentials
              </Button>
            </div>

            {loadingPresets ? (
              <p className="text-xs text-muted-foreground">Loading curated presets…</p>
            ) : presets.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No presets available right now. You can add servers anytime on{" "}
                <Link to="/servers" className="font-medium text-primary underline">
                  MCP Servers
                </Link>
                .
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {presets.slice(0, 8).map((preset) => (
                  <div
                    key={preset.id}
                    className="flex flex-col justify-between gap-2.5 rounded-lg border border-border bg-card p-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium">{preset.display_name}</span>
                        <Tag className="font-mono">
                          {preset.category}
                        </Tag>
                      </div>
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {preset.description}
                      </p>
                    </div>
                    <div className="flex items-center justify-end">
                      {preset.installed ? (
                        <Status tone="success">
                          <CheckCircle2 className="h-3 w-3" />
                          Installed
                        </Status>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={installingId === preset.id}
                          onClick={() => void handleInstallOne(preset)}
                        >
                          {installingId === preset.id ? "Installing…" : "Install"}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-4 text-xs">
              <Link
                to="/servers"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                Manage All MCP Servers
                <ExternalLink className="h-3 w-3" />
              </Link>
              <Link
                to="/servers?tab=import"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                Import Existing MCP Config
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-border/60 pt-4">
          <Button type="button" variant="outline" onClick={onBack} disabled={finishing}>
            Back
          </Button>
          <Button
            type="button"
            onClick={() => void handleFinishAtomic()}
            disabled={finishing || savingNetwork}
            data-testid="finish-setup-btn"
          >
            {finishing ? "Finishing…" : "Finish Setup"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
