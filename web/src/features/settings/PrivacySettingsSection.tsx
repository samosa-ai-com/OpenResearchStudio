import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { askToConfirm } from "@/components/ui/ask";
import { Fold } from "@/components/ui/Fold";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "@/features/studio/studioApi";
import type { TelemetryStatusResponse } from "@/features/shell/FirstRunPrivacyDialog";
import { plural } from "@/lib/labels";
import { USAGE_SENT_ITEMS, formatErrorMessage } from "./utils";


export function PrivacySettingsSection() {
  const queryClient = useQueryClient();

  const statusQuery = useQuery({
    queryKey: ["studio", "telemetry", "status"],
    queryFn: () => studioApi.get<TelemetryStatusResponse>("/telemetry/status"),
  });

  const toggleMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      studioApi.post<TelemetryStatusResponse>("/telemetry/consent", {
        terms_accepted: true,
        telemetry_enabled: enabled,
        surface: "settings",
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(["studio", "telemetry", "status"], res);
      pushToast(
        res.telemetry_enabled
          ? "Usage data is shared"
          : "Usage data is not shared"
      );
    },
    onError: (err) => {
      pushToast(
        formatErrorMessage(err, "Could not save your privacy choice."),
        "destructive"
      );
    },
  });

  const resetMutation = useMutation({
    mutationFn: () =>
      studioApi.post<TelemetryStatusResponse>("/telemetry/reset", {}),
    onSuccess: (res) => {
      queryClient.setQueryData(["studio", "telemetry", "status"], res);
      pushToast("Forgotten");
    },
    onError: (err) => {
      pushToast(
        formatErrorMessage(err, "Could not clear the list."),
        "destructive"
      );
    },
  });

  if (statusQuery.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-72 max-w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  if (statusQuery.isError) {
    return (
      <LoadError
        what="your privacy settings"
        error={statusQuery.error}
        onRetry={() => void statusQuery.refetch()}
      />
    );
  }

  const status = statusQuery.data;
  if (!status) return null;

  let sentence: string;
  if (status.env_disabled) {
    sentence = `Switched off on this computer by ${status.env_disabled_reason ?? ""}.`;
  } else if (!status.configured_in_build) {
    sentence = "This version cannot send anything, whatever you choose here.";
  } else if (!status.telemetry_enabled) {
    sentence = "Nothing is collected or sent.";
  } else if (status.server_paused) {
    sentence = "Nothing is sent right now: the receiving side has paused it.";
  } else if (status.effective_active === false) {
    sentence = "Nothing is sent yet.";
  } else {
    sentence = "It helps to find crashes and to decide what to build next.";
  }

  const events = status.recent_payloads ?? [];
  const eventHint = events.length === 0 ? "nothing" : plural(events.length, "event");
  const anonymousId = status.install_id_preview ?? null;

  const forget = async () => {
    const yes = await askToConfirm({
      title: "Forget the anonymous ID?",
      body: "The list of what was sent is emptied too.",
      confirmLabel: "Forget it",
      danger: true,
    });
    if (yes) resetMutation.mutate();
  };

  const emptyList = async () => {
    const yes = await askToConfirm({
      title: "Empty the list of what was sent?",
      body: "It cannot be brought back.",
      confirmLabel: "Empty it",
      danger: true,
    });
    if (yes) resetMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <label className="flex w-fit items-center gap-2 text-sm font-medium">
          <input
            id="privacy-telemetry-toggle"
            data-testid="privacy-telemetry-toggle"
            type="checkbox"
            checked={status.telemetry_enabled}
            disabled={status.env_disabled || toggleMutation.isPending}
            aria-describedby="privacy-telemetry-note"
            onChange={(e) => toggleMutation.mutate(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
          Share anonymous usage data
        </label>
        <p
          id="privacy-telemetry-note"
          className="text-sm text-muted-foreground"
        >
          {sentence}
        </p>
      </div>

      <p className="text-sm text-muted-foreground">
        Never sent: your projects, files, data, papers, prompts, keys or names.
        Your IP address is not stored.
      </p>

      <Fold title="What is sent">
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {USAGE_SENT_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Fold>

      <Fold title="What was sent so far" hint={eventHint}>
        <div className="space-y-3">
          {anonymousId && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">Anonymous ID</span>
              <code className="font-mono text-sm">{anonymousId}</code>
              <TextButton
                disabled={resetMutation.isPending}
                onClick={() => void forget()}
              >
                Forget this ID
              </TextButton>
            </div>
          )}
          {events.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing was sent.</p>
          ) : (
            <>
              {!anonymousId && (
                <TextButton
                  disabled={resetMutation.isPending}
                  onClick={() => void emptyList()}
                >
                  Empty this list
                </TextButton>
              )}
              <pre
                data-testid="privacy-recent-payloads"
                className="max-h-72 overflow-auto rounded-md border border-border p-3 font-mono text-xs leading-relaxed text-foreground"
              >
                {JSON.stringify(events, null, 2)}
              </pre>
            </>
          )}
        </div>
      </Fold>

      <Fold title="Every event and value">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="py-1.5 pr-4 font-medium">Event</th>
                <th className="py-1.5 font-medium">What it can say</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {status.schema.map((ev) => (
                <tr key={ev.event}>
                  <td className="py-2 pr-4 align-top font-mono font-medium text-foreground">
                    {ev.event}
                  </td>
                  <td className="py-2 font-mono text-xs text-muted-foreground">
                    {ev.props
                      .map((p) =>
                        p.kind === "words"
                          ? `${p.name} (${p.allowed_values?.join("|")})`
                          : p.kind === "count"
                            ? `${p.name} (int ${p.min}..${p.max})`
                            : `${p.name} (bool)`
                      )
                      .join(" · ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Fold>
    </div>
  );
}
