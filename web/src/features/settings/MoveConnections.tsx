import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { joinWords, plural } from "@/lib/labels";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import {
  downloadBackupFromApi,
  formatErrorMessage,
  readFileText,
  type BackupImportResponse,
  type CollisionPolicy,
  type ImportFormat,
  type ImportMode,
  type ImportSource,
} from "./utils";

export function MoveConnections() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  const [source, setSource] = useState<ImportSource | null>(null);
  const [mode, setMode] = useState<ImportMode>("merge");
  const [collisionPolicy, setCollisionPolicy] =
    useState<CollisionPolicy>("replace");
  const [plan, setPlan] = useState<{
    key: string;
    result: BackupImportResponse;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [downloading, setDownloading] = useState<ImportFormat | null>(null);

  const makeKey = (
    src: ImportSource,
    format: ImportFormat,
    nextMode: ImportMode,
    nextCollision: CollisionPolicy
  ) => `${src.name}|${src.content}|${format}|${nextMode}|${nextCollision}`;

  const runCheck = async (
    src: ImportSource,
    format: ImportFormat,
    nextMode: ImportMode,
    nextCollision: CollisionPolicy
  ) => {
    const key = makeKey(src, format, nextMode, nextCollision);
    const seq = ++seqRef.current;
    setPlan(null);
    setError(null);
    setChecking(true);
    try {
      const res = await api.post<BackupImportResponse>(
        "/api/v1/backup/import",
        {
          content: src.content,
          format,
          mode: nextMode,
          collision_policy: nextCollision,
          dry_run: true,
        }
      );
      if (seqRef.current !== seq) return;
      setPlan({ key, result: res });
    } catch (err) {
      if (seqRef.current !== seq) return;
      setError(formatErrorMessage(err, "Could not read that file."));
    } finally {
      if (seqRef.current === seq) setChecking(false);
    }
  };

  const handleFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) {
      seqRef.current += 1;
      setSource(null);
      setPlan(null);
      setChecking(false);
      setError(null);
      return;
    }
    const format: ImportFormat = file.name.toLowerCase().endsWith(".json")
      ? "json"
      : "yaml";
    let content: string;
    try {
      content = await readFileText(file);
    } catch (err) {
      setError(formatErrorMessage(err, "Could not read that file."));
      return;
    }
    const src: ImportSource = { content, format, name: file.name };
    setSource(src);
    void runCheck(src, format, mode, collisionPolicy);
  };

  const handleModeChange = (next: ImportMode) => {
    setMode(next);
    if (source) void runCheck(source, source.format, next, collisionPolicy);
  };

  const handleCollisionChange = (next: CollisionPolicy) => {
    setCollisionPolicy(next);
    if (source) void runCheck(source, source.format, mode, next);
  };

  const handleExport = async (format: ImportFormat) => {
    setDownloading(format);
    try {
      await downloadBackupFromApi(
        `/api/v1/backup/export?format=${format}`,
        `openresearchstudio-config.${format}`
      );
    } catch (err) {
      pushToast(
        formatErrorMessage(err, "Could not download the connections."),
        "destructive"
      );
    } finally {
      setDownloading(null);
    }
  };

  const currentKey = source
    ? makeKey(source, source.format, mode, collisionPolicy)
    : null;
  const goodPlan =
    source && plan && plan.key === currentKey ? plan.result : null;

  const handleImport = async () => {
    if (!source || !goodPlan || importing) return;
    const src = source;
    const importMode = mode;
    const collision = collisionPolicy;
    if (importMode === "replace") {
      const yes = await askToConfirm({
        title: "Replace all your connections?",
        body: "Your servers, devices, roles and access tokens are removed. Every agent then needs a new access token.",
        confirmLabel: "Replace all",
        danger: true,
      });
      if (!yes) return;
    }
    const seq = ++seqRef.current;
    setImporting(true);
    setError(null);
    try {
      await api.post<BackupImportResponse>("/api/v1/backup/import", {
        content: src.content,
        format: src.format,
        mode: importMode,
        collision_policy: collision,
        dry_run: false,
      });
      if (seqRef.current === seq) seqRef.current += 1;
      pushToast("Connections brought in");
      setSource(null);
      setPlan(null);
      setChecking(false);
      setError(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      void queryClient.invalidateQueries();
    } catch (err) {
      if (seqRef.current === seq) seqRef.current += 1;
      setPlan(null);
      setError(formatErrorMessage(err, "Could not bring the connections in."));
    } finally {
      setImporting(false);
    }
  };

  let summary = "Nothing would change.";
  if (goodPlan) {
    const addParts: string[] = [];
    if (goodPlan.servers_added > 0) {
      addParts.push(plural(goodPlan.servers_added, "server"));
    }
    if (goodPlan.machines_added > 0) {
      addParts.push(plural(goodPlan.machines_added, "device"));
    }
    if (goodPlan.agents_added > 0) {
      addParts.push(plural(goodPlan.agents_added, "role"));
    }
    const changeParts: string[] = [];
    if (goodPlan.servers_updated > 0) {
      changeParts.push(plural(goodPlan.servers_updated, "server"));
    }
    if (goodPlan.machines_updated > 0) {
      changeParts.push(plural(goodPlan.machines_updated, "device"));
    }
    if (goodPlan.agents_updated > 0) {
      changeParts.push(plural(goodPlan.agents_updated, "role"));
    }
    if (addParts.length > 0 || changeParts.length > 0) {
      summary = [
        addParts.length > 0 ? `Adds ${joinWords(addParts)}.` : "",
        changeParts.length > 0 ? `Changes ${joinWords(changeParts)}.` : "",
      ]
        .filter(Boolean)
        .join(" ");
    }
  }

  return (
    <Fold
      title="Move connections to another studio"
      hint="servers, devices and roles, without secrets"
    >
      <div className="space-y-5">
        <section className="space-y-2">
          <p className="text-sm font-medium">Take them out</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={downloading !== null}
              onClick={() => void handleExport("yaml")}
            >
              Download as YAML
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={downloading !== null}
              onClick={() => void handleExport("json")}
            >
              Download as JSON
            </Button>
          </div>
        </section>

        <section className="space-y-3">
          <p className="text-sm font-medium">Bring them in</p>
          <Field label="Connections file" className="max-w-sm">
            <input
              ref={fileInputRef}
              type="file"
              accept=".yaml,.yml,.json"
              disabled={importing}
              onChange={(e) => void handleFileChange(e)}
              className="block w-full text-sm text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground hover:file:bg-accent"
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="What happens to the ones you have">
              <select
                value={mode}
                disabled={importing}
                onChange={(e) =>
                  handleModeChange(e.target.value as ImportMode)
                }
                className={selectClass}
              >
                <option value="merge">Keep them and add the new ones</option>
                <option value="replace">Replace all of them</option>
              </select>
            </Field>
            {mode === "merge" && (
              <Field label="When a name is there already">
                <select
                  value={collisionPolicy}
                  disabled={importing}
                  onChange={(e) =>
                    handleCollisionChange(e.target.value as CollisionPolicy)
                  }
                  className={selectClass}
                >
                  <option value="replace">Use the one from the file</option>
                  <option value="skip">Keep mine</option>
                  <option value="rename">Keep both</option>
                </select>
              </Field>
            )}
          </div>

          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}

          {goodPlan && !error && (
            <div className="space-y-2">
              <p className="text-sm">{summary}</p>
              {goodPlan.missing_secrets.length > 0 && (
                <p className="text-sm">
                  Add these secrets afterwards:{" "}
                  {goodPlan.missing_secrets.join(", ")}
                </p>
              )}
              <Button
                type="button"
                size="sm"
                disabled={importing || checking}
                onClick={() => void handleImport()}
              >
                Bring them in
              </Button>
            </div>
          )}
        </section>
      </div>
    </Fold>
  );
}
