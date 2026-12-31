import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { joinWords } from "@/lib/labels";
import { PasteEnv } from "./PasteEnv";
import { SecretForm } from "./SecretForm";
import {
  formatErrorMessage,
  type SecretDeleteResponse,
  type SecretListResponseDTO,
  type SecretSummaryDTO,
} from "./utils";

export function SecretsVaultSection() {
  const queryClient = useQueryClient();
  const addButtonRef = useRef<HTMLButtonElement | null>(null);

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SecretSummaryDTO | null>(null);
  const [refocusAdd, setRefocusAdd] = useState(false);

  const secretsQuery = useQuery({
    queryKey: ["secrets"],
    queryFn: () => api.get<SecretListResponseDTO>("/api/v1/secrets"),
  });

  const deleteMutation = useMutation({
    mutationFn: ({ name, force }: { name: string; force: boolean }) =>
      api.delete<SecretDeleteResponse>(
        `/api/v1/secrets/${encodeURIComponent(name)}`,
        { query: force ? { force: true } : undefined }
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["secrets"] });
      pushToast(`Deleted ${res.name}`);
    },
    onError: (err, vars) => {
      pushToast(
        formatErrorMessage(err, `Could not delete ${vars.name}.`),
        "destructive"
      );
      void queryClient.invalidateQueries({ queryKey: ["secrets"] });
    },
  });

  const secrets = secretsQuery.data?.items ?? [];
  const vaultHealth = secretsQuery.data?.vault_health;
  const formOpen =
    adding || editing !== null || (secretsQuery.isSuccess && secrets.length === 0);

  useEffect(() => {
    if (!refocusAdd || formOpen) return;
    addButtonRef.current?.focus();
    setRefocusAdd(false);
  }, [refocusAdd, formOpen]);

  if (secretsQuery.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-80 max-w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (secretsQuery.isError) {
    return (
      <LoadError
        what="your secrets"
        error={secretsQuery.error}
        onRetry={() => void secretsQuery.refetch()}
      />
    );
  }

  const confirmDelete = async (secret: SecretSummaryDTO) => {
    const names = [
      ...new Set(secret.referenced_by.map((ref) => ref.server_display_name)),
    ];
    const used = names.length > 0;
    const yes = await askToConfirm({
      title: `Delete ${secret.name}?`,
      body: used
        ? `${joinWords(names)} ${names.length > 1 ? "use" : "uses"} it and stops working without it.`
        : "It cannot be brought back.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (yes) {
      deleteMutation.mutate({ name: secret.name, force: used });
    }
  };

  const closeForm = () => {
    setEditing(null);
    setAdding(false);
    setRefocusAdd(true);
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Keys and passwords for your tools. The studio never shows them again.
      </p>

      {vaultHealth && !vaultHealth.available && (
        <p className="text-sm text-warning">
          Secrets cannot be used right now. {vaultHealth.detail}
        </p>
      )}

      {secrets.length > 0 && <ul aria-label="Secrets" className="divide-y divide-border">
        {secrets.map((secret) => {
          const names = [
            ...new Set(
              secret.referenced_by.map((ref) => ref.server_display_name)
            ),
          ];
          const usedLabel =
            names.length > 0 ? `Used by ${joinWords(names)}` : "Not used";
          return (
            <li
              key={secret.name}
              className="flex items-start justify-between gap-3 py-3"
            >
              <div className="min-w-0 space-y-1">
                <p className="break-all font-mono text-sm font-medium">
                  {secret.name}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Tag>{usedLabel}</Tag>
                </div>
                {secret.description && (
                  <p className="text-sm text-muted-foreground">
                    {secret.description}
                  </p>
                )}
              </div>
              <ActionsMenu
                label={`Actions for ${secret.name}`}
                actions={[
                  {
                    label: "Replace the value",
                    Icon: Pencil,
                    onSelect: () => {
                      setAdding(false);
                      setEditing(secret);
                    },
                  },
                  {
                    label: "Delete",
                    Icon: Trash2,
                    danger: true,
                    disabled: deleteMutation.isPending,
                    onSelect: () => void confirmDelete(secret),
                  },
                ]}
              />
            </li>
          );
        })}
      </ul>}

      {formOpen ? (
        <SecretForm
          key={editing?.name ?? "new"}
          secret={editing}
          existingNames={secrets.map((secret) => secret.name)}
          showCancel={secrets.length > 0}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <div>
          <Button
            ref={addButtonRef}
            type="button"
            size="sm"
            onClick={() => setAdding(true)}
          >
            Add a secret
          </Button>
        </div>
      )}

      <Fold title="Paste a .env file">
        <PasteEnv />
      </Fold>

      <Fold title="How secrets are kept">
        {vaultHealth && (
          <div className="space-y-1 text-sm">
            <p>{vaultHealth.detail}</p>
            {vaultHealth.env_file_detail && (
              <p className="text-muted-foreground">
                {vaultHealth.env_file_detail}
              </p>
            )}
            <p>
              Write <code className="font-mono">{"${secret:NAME}"}</code> where
              a tool needs one.
            </p>
          </div>
        )}
      </Fold>
    </div>
  );
}
