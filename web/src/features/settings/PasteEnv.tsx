import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { joinWords, plural } from "@/lib/labels";
import {
  formatErrorMessage,
  parseDotenvPreview,
  type SecretBulkEnvRequest,
  type SecretBulkEnvResponse,
} from "./utils";

export function PasteEnv() {
  const queryClient = useQueryClient();
  const [dotenvText, setDotenvText] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [result, setResult] = useState<SecretBulkEnvResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => parseDotenvPreview(dotenvText), [dotenvText]);

  const bulkMutation = useMutation({
    mutationFn: (payload: SecretBulkEnvRequest) =>
      api.post<SecretBulkEnvResponse>("/api/v1/secrets/bulk-env", payload),
    onSuccess: (res) => {
      setResult(res);
      setError(null);
      setDotenvText("");
      void queryClient.invalidateQueries({ queryKey: ["secrets"] });
    },
    onError: (err) => {
      setError(formatErrorMessage(err, "Could not save the secrets."));
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (preview.validNames.length === 0 || bulkMutation.isPending) return;
    setError(null);
    bulkMutation.mutate({
      dotenv_text: dotenvText,
      overwrite_existing: overwrite,
    });
  };

  const foundPart =
    preview.validNames.length > 0
      ? `Found ${joinWords(preview.validNames)}.`
      : "";
  const badPart =
    preview.invalidLines > 0
      ? `${plural(preview.invalidLines, "line")} cannot be read.`
      : "";
  const previewLine = [foundPart, badPart].filter(Boolean).join(" ");
  const savedCount = result ? result.created.length + result.updated.length : 0;

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <textarea
        aria-label="Lines of the file"
        rows={5}
        value={dotenvText}
        onChange={(e) => setDotenvText(e.target.value)}
        className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />

      {previewLine && (
        <p className="text-sm text-muted-foreground">{previewLine}</p>
      )}

      <label className="flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={overwrite}
          onChange={(e) => setOverwrite(e.target.checked)}
          className="h-4 w-4 accent-primary"
        />
        Replace the ones I have already
      </label>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <Button
        type="submit"
        size="sm"
        disabled={preview.validNames.length === 0 || bulkMutation.isPending}
      >
        {preview.validNames.length > 0
          ? `Save ${plural(preview.validNames.length, "secret")}`
          : "Save secrets"}
      </Button>

      {result && (
        <div role="status" className="space-y-1 text-sm">
          <p>
            {savedCount > 0
              ? `Saved ${plural(savedCount, "secret")}`
              : "Saved nothing"}
          </p>
          {result.skipped.length > 0 && (
            <p>
              Left out, because it is there already or empty:{" "}
              {result.skipped.join(", ")}
            </p>
          )}
          {result.errors.map((entry) => (
            <p key={`${entry.key}-${entry.message}`} className="text-danger">
              {entry.key}: {entry.message}
            </p>
          ))}
        </div>
      )}
    </form>
  );
}
