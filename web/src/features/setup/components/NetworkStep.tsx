import { useState, type KeyboardEvent, type RefObject } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { Choices } from "@/features/settings/Choices";
import { isLocalAddress } from "@/features/settings/utils";
import { Field } from "@/features/studio/pipeline/Field";
import { presetsQuery } from "@/features/servers/queries";
import { api } from "@/lib/api";
import { joinWords } from "@/lib/labels";
import type { AuthStatusResponse, SettingsResponseDTO } from "../types";
import { StepActions } from "./StepActions";

export function NetworkStep({
  titleRef,
  settings,
  authStatus,
  onSettingsUpdated,
  onPasswordSet,
  onBack,
  onComplete,
}: {
  titleRef: RefObject<HTMLHeadingElement | null>;
  settings: SettingsResponseDTO;
  authStatus: AuthStatusResponse | null;
  onSettingsUpdated: (next: SettingsResponseDTO) => void;
  onPasswordSet: () => void;
  onBack: () => void;
  onComplete: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const presetsQ = useQuery(presetsQuery);

  const [choice, setChoice] = useState<"local" | "lan">(
    settings.lan_mode_enabled ? "lan" : "local"
  );
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordWasSet, setPasswordWasSet] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const addBasicsM = useMutation({
    mutationFn: () =>
      api.post("/api/v1/studio/mcp-presets/install-essentials", {}),
    onSuccess: async () => {
      pushToast("Added");
      await queryClient.invalidateQueries({ queryKey: presetsQuery.queryKey });
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
    },
    onError: (err: Error) =>
      pushToast(`Could not add them: ${err.message}`, "destructive"),
  });

  const lan = choice === "lan";
  const passwordSet =
    passwordWasSet ||
    Boolean(authStatus?.password_set ?? settings.network_info.password_set);
  const remoteUrls = (settings.network_info.candidate_urls ?? []).filter(
    (candidate) => !isLocalAddress(candidate.url)
  );
  const basics = (presetsQ.data?.presets ?? []).filter(
    (preset) => preset.essential && preset.runtime_ready && !preset.installed
  );

  const handleFinish = async () => {
    setError(null);
    const needsPassword = lan && !passwordSet;
    if (needsPassword) {
      if (newPassword.trim().length < 8) {
        setError("Use at least 8 characters.");
        return;
      }
      if (newPassword !== confirmPassword) {
        setError("The two passwords are not the same.");
        return;
      }
    }

    setBusy(true);
    try {
      if (needsPassword) {
        await api.post("/api/v1/auth/password", {
          new_password: newPassword,
          revoke_other_sessions: true,
        });
        setPasswordWasSet(true);
        onPasswordSet();
      }

      const wantLan = choice === "lan";
      if (wantLan !== settings.lan_mode_enabled) {
        const updated = await api.patch<SettingsResponseDTO>(
          "/api/v1/settings",
          {
            lan_mode_enabled: wantLan,
            bind_host: wantLan ? "0.0.0.0" : "127.0.0.1",
          }
        );
        onSettingsUpdated(updated);
      }

      await onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not finish setup.");
    } finally {
      setBusy(false);
    }
  };

  const onSubmitKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void handleFinish();
    }
  };

  return (
    <div className="space-y-6">
      <h2
        ref={titleRef}
        tabIndex={-1}
        className="text-lg font-semibold focus:outline-none"
      >
        Who can open the studio?
      </h2>

      <Choices
        legend="Choose one"
        options={[
          { value: "local", name: "Only this computer" },
          {
            value: "lan",
            name: "Other devices in my network too",
            note: "Also over Tailscale. It needs a password.",
          },
        ]}
        value={choice}
        onChange={(next) => {
          setChoice(next === "lan" ? "lan" : "local");
          setError(null);
        }}
      />

      {lan && (
        <div className="space-y-4">
          {!passwordSet && (
            <div className="space-y-4">
              <Field label="New password" className="max-w-sm">
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  disabled={busy}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    setError(null);
                  }}
                  onKeyDown={onSubmitKey}
                />
              </Field>
              <Field label="Repeat it" className="max-w-sm">
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  disabled={busy}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setError(null);
                  }}
                  onKeyDown={onSubmitKey}
                />
              </Field>
            </div>
          )}

          <div className="space-y-1">
            <p className="text-sm">From another device, open:</p>
            <ul className="space-y-1">
              {remoteUrls.map((candidate) => (
                <li key={candidate.url}>
                  <span className="break-all font-mono text-sm">
                    {candidate.url}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {settings.network_info.effective_scheme === "http" && (
            <p className="text-sm text-warning">
              The connection is not encrypted. Use it only in a network you trust.
            </p>
          )}

          {!settings.lan_mode_enabled && (
            <p className="text-sm text-muted-foreground">
              Restart the studio afterwards, so that they can open it.
            </p>
          )}
        </div>
      )}

      <section aria-label="Tools for your agent" className="space-y-2">
        <h2 className="text-base font-semibold">Tools for your agent</h2>
        {presetsQ.isLoading || presetsQ.isError ? null : basics.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm">
              Not added yet: {joinWords(basics.map((preset) => preset.display_name))}.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={addBasicsM.isPending}
              onClick={() => addBasicsM.mutate()}
            >
              {addBasicsM.isPending ? "Adding..." : "Add them"}
            </Button>
          </div>
        ) : (
          <p className="text-sm">Your agent has the basic tools.</p>
        )}
        <p className="text-sm text-muted-foreground">
          You find more under{" "}
          <Link to="/servers" className={factLinkClass}>
            Upstream Tools
          </Link>
          .
        </p>
      </section>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <StepActions
        onBack={onBack}
        nextLabel={busy ? "Finishing..." : "Finish"}
        onNext={() => void handleFinish()}
        nextDisabled={busy}
        backDisabled={busy}
      />
    </div>
  );
}
