import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { RemovableChip, Status, factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { Field } from "@/features/studio/pipeline/Field";
import { Choices } from "./Choices";
import {
  formatErrorMessage,
  isLocalAddress,
  pageIsOnOtherHost,
  type SettingsPatchRequest,
  type SettingsResponseDTO,
} from "./utils";

function StringListEditor({
  id,
  label,
  items,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  items: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState("");

  const addItem = () => {
    const trimmed = draft.trim();
    if (!trimmed || disabled) return;
    if (!items.includes(trimmed)) onChange([...items, trimmed]);
    setDraft("");
  };

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        {label}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addItem();
            }
          }}
          className="font-mono"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || !draft.trim()}
          onClick={addItem}
        >
          Add
        </Button>
      </div>
      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <RemovableChip
              key={item}
              className="font-mono"
              removeLabel={`Remove ${item}`}
              onRemove={() => {
                if (!disabled) onChange(items.filter((value) => value !== item));
              }}
            >
              {item}
            </RemovableChip>
          ))}
        </div>
      )}
    </div>
  );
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
      queryClient.setQueryData(["settings"], updated);
      void queryClient.invalidateQueries({ queryKey: ["auth"] });
      void queryClient.invalidateQueries({ queryKey: ["auth-status"] });
      pushToast("Saved");
    },
    onError: (err) => {
      setSaveError(formatErrorMessage(err, "Could not save the network settings."));
    },
  });

  if (settingsQuery.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-80 max-w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-10 w-48" />
      </div>
    );
  }

  if (settingsQuery.isError) {
    return (
      <LoadError
        what="the network settings"
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    );
  }

  const data = settingsQuery.data;
  if (!data) return null;

  const passwordSet = data.network_info.password_set;
  const restartRequired = data.network_info.restart_required;
  const scheme = data.network_info.effective_scheme;
  const remoteUrls = (data.network_info.candidate_urls ?? []).filter(
    (candidate) => !isLocalAddress(candidate.url)
  );

  const isDirty =
    bindHost.trim() !== data.bind_host.trim() ||
    bindPort.trim() !== String(data.bind_port) ||
    lanMode !== data.lan_mode_enabled ||
    JSON.stringify(allowedHosts) !== JSON.stringify(data.allowed_hosts) ||
    JSON.stringify(allowedOrigins) !== JSON.stringify(data.allowed_origins) ||
    tlsEnabled !== data.tls_enabled ||
    tlsCertPath.trim() !== (data.tls_cert_path ?? "") ||
    tlsKeyPath.trim() !== (data.tls_key_path ?? "");

  const chooseAccess = (next: string) => {
    if (next === "lan") {
      setLanMode(true);
      const host = bindHost.trim().toLowerCase();
      if (
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "::1" ||
        host === "[::1]"
      ) {
        setBindHost("0.0.0.0");
      }
      return;
    }
    const apply = () => {
      setLanMode(false);
      setBindHost("127.0.0.1");
    };
    if (pageIsOnOtherHost()) {
      void askToConfirm({
        title: "Close the studio for other devices?",
        body: "You are on another device now, so this page stops working too.",
        confirmLabel: "Close it",
        danger: true,
      }).then((yes) => {
        if (yes) apply();
      });
      return;
    }
    apply();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const portText = bindPort.trim();
    const parsedPort = Number(portText);
    if (
      !/^\d+$/.test(portText) ||
      !Number.isInteger(parsedPort) ||
      parsedPort < 1 ||
      parsedPort > 65535
    ) {
      setSaveError("The port must be a number from 1 to 65535.");
      return;
    }
    if (lanMode && !passwordSet) return;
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

  return (
    <div className="space-y-6">
      {restartRequired && (
        <Status tone="warning">
          Restart the studio to use the new settings.
        </Status>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Choices
          legend="Who can open the studio?"
          options={[
            { value: "local", name: "Only this computer" },
            {
              value: "lan",
              name: "Other devices in my network too",
              note: "Also over Tailscale. It needs a password.",
            },
          ]}
          value={lanMode ? "lan" : "local"}
          onChange={chooseAccess}
        />

        {lanMode && (
          <div className="space-y-3">
            {!passwordSet && (
              <p className="text-sm">
                <Link
                  to="/settings?tab=security"
                  className={factLinkClass}
                >
                  Set a password first
                </Link>
              </p>
            )}
            <div className="space-y-1">
              <p className="text-sm">From another device, open:</p>
              <ul className="space-y-1">
                {remoteUrls.map((candidate) => (
                  <li
                    key={candidate.url}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <span className="break-all font-mono text-sm">
                      {candidate.url}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Copy ${candidate.url}`}
                      onClick={() =>
                        void copyToClipboard(candidate.url, {
                          label: "the address",
                        })
                      }
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
            {scheme === "http" && (
              <p className="text-sm text-warning">
                The connection is not encrypted. Use it only in a network you
                trust.
              </p>
            )}
          </div>
        )}

        <Fold title="Advanced" hint="port, HTTPS, extra addresses">
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Address to listen on">
                <Input
                  value={bindHost}
                  onChange={(e) => setBindHost(e.target.value)}
                  className="font-mono"
                />
              </Field>
              <Field label="Port">
                <Input
                  type="text"
                  inputMode="numeric"
                  value={bindPort}
                  onChange={(e) => setBindPort(e.target.value)}
                  className="font-mono"
                />
              </Field>
            </div>

            <label className="flex w-fit items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={tlsEnabled}
                onChange={(e) => setTlsEnabled(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              Use HTTPS
            </label>

            {tlsEnabled && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Certificate file">
                  <Input
                    value={tlsCertPath}
                    onChange={(e) => setTlsCertPath(e.target.value)}
                    className="font-mono"
                  />
                </Field>
                <Field label="Key file">
                  <Input
                    value={tlsKeyPath}
                    onChange={(e) => setTlsKeyPath(e.target.value)}
                    className="font-mono"
                  />
                </Field>
              </div>
            )}

            <StringListEditor
              id="allowed-hosts-input"
              label="Other names for this computer"
              items={allowedHosts}
              onChange={setAllowedHosts}
              disabled={patchMutation.isPending}
            />
            <StringListEditor
              id="allowed-origins-input"
              label="Web pages that may use it"
              items={allowedOrigins}
              onChange={setAllowedOrigins}
              disabled={patchMutation.isPending}
            />
          </div>
        </Fold>

        {saveError && (
          <p role="alert" className="text-sm text-danger">
            {saveError}
          </p>
        )}

        <Button
          type="submit"
          size="sm"
          disabled={
            patchMutation.isPending || !isDirty || (lanMode && !passwordSet)
          }
        >
          Save
        </Button>
      </form>
    </div>
  );
}
