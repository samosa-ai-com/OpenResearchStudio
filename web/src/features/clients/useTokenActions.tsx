import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, RefreshCw, Trash2 } from "lucide-react";
import type { MenuAction } from "@/components/ui/ActionsMenu";
import { askToConfirm } from "@/components/ui/ask";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { ReplaceToken } from "./ReplaceToken";
import { TokenOneTimeModal, type OneTimeTokenPayload } from "./TokenOneTimeModal";
import type { ClientTokenDTO, ClientTokenRotateResponse } from "./utils";

/** Replace, revoke and delete a token. Render `dialogs` once on the page that uses it. */
export function useTokenActions(): {
  actionsFor: (token: ClientTokenDTO) => MenuAction[];
  showOnce: (payload: OneTimeTokenPayload) => void;
  dialogs: ReactNode;
} {
  const queryClient = useQueryClient();
  const [replacing, setReplacing] = useState<ClientTokenDTO | null>(null);
  const [oneTime, setOneTime] = useState<OneTimeTokenPayload | null>(null);

  const changed = () => {
    for (const key of ["all-tokens", "agent-tokens", "agents", "machines"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const failed = (err: Error) => pushToast(err.message, "destructive");

  const replaceM = useMutation({
    mutationFn: ({ id, overlap }: { id: string; overlap: number }) =>
      api.post<ClientTokenRotateResponse>(`/api/v1/tokens/${encodeURIComponent(id)}/rotate`, {
        overlap_minutes: overlap,
      }),
    onSuccess: (res) => {
      changed();
      setReplacing(null);
      setOneTime({
        mode: "rotate",
        token: res.token,
        tokenPrefix: res.new_token_record.token_prefix,
        label: res.new_token_record.label,
        warning: res.warning,
        overlapMinutes: res.overlap_minutes,
        previousTokenValidUntil: res.previous_token_valid_until,
      });
    },
    onError: failed,
  });
  const revokeM = useMutation({
    mutationFn: (id: string) =>
      api.post<ClientTokenDTO>(`/api/v1/tokens/${encodeURIComponent(id)}/revoke`),
    onSuccess: () => {
      changed();
      pushToast("Token revoked");
    },
    onError: failed,
  });
  const deleteM = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/tokens/${encodeURIComponent(id)}`),
    onSuccess: () => {
      changed();
      pushToast("Token deleted");
    },
    onError: failed,
  });

  const revoke = async (token: ClientTokenDTO) => {
    const yes = await askToConfirm({
      title: `Revoke token "${token.label}"?`,
      body: "Anything still using it can no longer connect.",
      confirmLabel: "Revoke",
      danger: true,
    });
    if (yes) revokeM.mutate(token.id);
  };
  const remove = async (token: ClientTokenDTO) => {
    const yes = await askToConfirm({
      title: `Delete token "${token.label}"?`,
      body: "It no longer works. This removes it from the list.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (yes) deleteM.mutate(token.id);
  };

  return {
    actionsFor: (token) =>
      token.status === "active"
        ? [
            { label: "Replace", Icon: RefreshCw, onSelect: () => setReplacing(token) },
            { label: "Revoke", Icon: Ban, danger: true, onSelect: () => void revoke(token) },
          ]
        : [{ label: "Delete", Icon: Trash2, danger: true, onSelect: () => void remove(token) }],
    showOnce: setOneTime,
    dialogs: (
      <>
        {replacing && (
          <ReplaceToken
            token={replacing}
            busy={replaceM.isPending}
            onReplace={(overlap) => replaceM.mutate({ id: replacing.id, overlap })}
            onClose={() => setReplacing(null)}
          />
        )}
        <TokenOneTimeModal payload={oneTime} onClose={() => setOneTime(null)} />
      </>
    ),
  };
}
