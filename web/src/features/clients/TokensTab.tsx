import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Field } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { plural } from "@/lib/labels";
import type { OneTimeTokenPayload } from "./TokenOneTimeModal";
import { TokenRow } from "./TokenRow";
import { useTokenActions } from "./useTokenActions";
import type { ClientTokenCreateResponse, ClientTokenListResponse } from "./utils";

function NewToken({
  agentId,
  onCreated,
  onClose,
}: {
  agentId: string;
  onCreated: (payload: OneTimeTokenPayload) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createM = useMutation({
    mutationFn: (payload: { label: string; ttl_days: number | null }) =>
      api.post<ClientTokenCreateResponse>(`/api/v1/agents/${agentId}/tokens`, payload),
    onSuccess: (res) => {
      for (const key of ["agent-tokens", "all-tokens", "agents", "machines"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      onCreated({
        mode: "create",
        token: res.token,
        tokenPrefix: res.token_record.token_prefix,
        label: res.token_record.label,
        warning: res.warning,
      });
      onClose();
    },
    onError: (err: Error) => setError(err.message),
  });

  return (
    <form
      aria-label="New token"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const ttl = days.trim() ? Number(days) : null;
        if (ttl !== null && (!Number.isInteger(ttl) || ttl <= 0)) {
          setError("Days must be a whole number above zero.");
          return;
        }
        setError(null);
        createM.mutate({ label: label.trim() || "default", ttl_days: ttl });
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Token name" className="min-w-48 flex-1 md:max-w-xs">
          <Input
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g., cursor-laptop"
          />
        </Field>
        <Field label="Works for (days)" className="w-36">
          <Input
            type="number"
            min={1}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            placeholder="No end"
          />
        </Field>
        <Button type="submit" disabled={createM.isPending}>
          {createM.isPending ? "Creating..." : "Create token"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

export function TokensTab({ agentId, roleName }: { agentId: string; roleName: string }) {
  const [adding, setAdding] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const { actionsFor, showOnce, dialogs } = useTokenActions();

  const tokensQ = useQuery({
    queryKey: ["agent-tokens", agentId],
    queryFn: () =>
      api.get<ClientTokenListResponse>(`/api/v1/agents/${agentId}/tokens`, {
        query: { include_revoked: true },
      }),
  });
  const tokens = tokensQ.data?.items ?? [];
  const working = tokens.filter((token) => token.status === "active");
  const old = tokens.filter((token) => token.status !== "active");
  const shown = showOld ? [...working, ...old] : working;

  return (
    <div className="space-y-4">
      {adding ? (
        <NewToken agentId={agentId} onCreated={showOnce} onClose={() => setAdding(false)} />
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          New token
        </Button>
      )}

      {tokensQ.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : tokensQ.isError ? (
        <LoadError what="the tokens" error={tokensQ.error} onRetry={() => void tokensQ.refetch()} />
      ) : shown.length > 0 ? (
        <ul className="divide-y divide-border border-y border-border">
          {shown.map((token) => (
            <TokenRow key={token.id} token={token} actions={actionsFor(token)} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No agent connects as {roleName} yet.</p>
      )}

      {old.length > 0 && (
        <TextButton onClick={() => setShowOld((was) => !was)}>
          {showOld ? "Hide old tokens" : `Show ${plural(old.length, "old token")}`}
        </TextButton>
      )}
      {dialogs}
    </div>
  );
}
