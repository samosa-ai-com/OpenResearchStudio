import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "../studioApi";
import { Field } from "../pipeline/Field";
import type { HumanRequestDTO } from "./types";

function suggestSecretName(req: HumanRequestDTO): string {
  const raw = req.expected_artifact || req.title || "API_KEY";
  const cleaned = raw
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase()
    .slice(0, 48);
  return cleaned || "API_KEY";
}

/** A key or password, saved straight to the vault. */
export function SecretAnswer({
  req,
  onDone,
}: {
  req: HumanRequestDTO;
  onDone: () => void;
}) {
  const [secretName, setSecretName] = useState(suggestSecretName(req));
  const [secretValue, setSecretValue] = useState("");

  const secretM = useMutation({
    mutationFn: () =>
      studioApi.post(`/human-requests/${req.id}/fulfill-secret`, {
        secret_name: secretName.trim(),
        secret_value: secretValue,
        description: req.title,
        note: "",
      }),
    onSuccess: () => {
      pushToast(`Saved ${secretName.trim()} to the vault`);
      setSecretValue("");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (secretName.trim() && secretValue) secretM.mutate();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name in the vault">
          <Input
            value={secretName}
            onChange={(e) => setSecretName(e.target.value)}
            className="font-mono"
            required
          />
        </Field>
        <Field label="Key or password">
          <Input
            type="password"
            autoComplete="off"
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            className="font-mono"
            required
          />
        </Field>
      </div>
      <p className="text-sm text-muted-foreground">
        It is stored encrypted and never shown in the inbox or a chat.
      </p>
      <Button
        type="submit"
        size="sm"
        disabled={secretM.isPending || !secretName.trim() || !secretValue}
      >
        Save to vault
      </Button>
    </form>
  );
}
