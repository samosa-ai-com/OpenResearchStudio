import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { Field } from "@/features/studio/pipeline/Field";
import {
  formatErrorMessage,
  type SecretPutRequest,
  type SecretPutResponse,
  type SecretSummaryDTO,
} from "./utils";

export function SecretForm({
  secret,
  existingNames,
  showCancel,
  onSaved,
  onCancel,
}: {
  secret: SecretSummaryDTO | null;
  existingNames: string[];
  showCancel: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const valueRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState(secret?.name ?? "");
  const [value, setValue] = useState("");
  const [description, setDescription] = useState(secret?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const replacing = secret !== null;
  const trimmedName = name.trim();
  const alreadyExists =
    !replacing && trimmedName !== "" && existingNames.includes(trimmedName);

  useEffect(() => {
    if (replacing) valueRef.current?.focus();
  }, [replacing]);

  const putMutation = useMutation({
    mutationFn: ({ target, payload }: { target: string; payload: SecretPutRequest }) =>
      api.put<SecretPutResponse>(
        `/api/v1/secrets/${encodeURIComponent(target)}`,
        payload
      ),
    onSuccess: (_res, vars) => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["secrets"] });
      pushToast(`Saved ${vars.target}`);
      onSaved();
    },
    onError: (err) => {
      setError(formatErrorMessage(err, "Could not save the secret."));
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedName || !value || putMutation.isPending) return;
    setError(null);
    putMutation.mutate({
      target: trimmedName,
      payload: {
        value,
        description: description.trim() || null,
      },
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <Field label="Name" className="max-w-sm">
        <Input
          value={name}
          readOnly={replacing}
          autoFocus={!replacing && showCancel}
          onChange={(e) => setName(e.target.value)}
          className="font-mono"
        />
      </Field>

      {alreadyExists && (
        <p className="text-sm text-muted-foreground">
          You already have {trimmedName}. Saving replaces it.
        </p>
      )}

      <Field label="Value" className="max-w-sm">
        <Input
          ref={valueRef}
          type="password"
          autoComplete="new-password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>

      <Field label="Note (optional)" className="max-w-sm">
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!trimmedName || !value || putMutation.isPending}
        >
          Save
        </Button>
        {showCancel && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={putMutation.isPending}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
