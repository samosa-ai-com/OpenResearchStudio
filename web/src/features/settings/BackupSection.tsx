import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Database, Download, Upload } from "lucide-react";
import { api } from "@/lib/api";
import { askToConfirm } from "@/components/ui/ask";
import { Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { pushToast } from "@/components/ui/toast";
import {
  downloadBackupFromApi,
  formatErrorMessage,
  type BackupImportRequest,
  type BackupImportResponse,
} from "./utils";

export function BackupSection() {
  const queryClient = useQueryClient();

  const [downloading, setDownloading] = useState<string | null>(null);
  const [importFilename, setImportFilename] = useState<string | null>(null);
  const [importContent, setImportContent] = useState("");
  const [importFormat, setImportFormat] = useState<"yaml" | "json">("yaml");
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [collisionPolicy, setCollisionPolicy] = useState<
    "replace" | "skip" | "rename"
  >("replace");
  const [dryRun, setDryRun] = useState(true);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<BackupImportResponse | null>(
    null
  );

  const importMutation = useMutation({
    mutationFn: (payload: BackupImportRequest) =>
      api.post<BackupImportResponse>("/api/v1/backup/import", payload),
    onSuccess: (res) => {
      setImportResult(res);
      setImportError(null);
      if (!res.dry_run) {
        void queryClient.invalidateQueries();
      }
      pushToast(
        res.dry_run
          ? "Dry-run import validated"
          : "Configuration backup imported"
      );
    },
    onError: (err) => {
      setImportError(
        formatErrorMessage(err, "Failed to import configuration backup.")
      );
    },
  });

  const handleDownload = async (
    key: string,
    url: string,
    filename: string,
    label: string
  ) => {
    setDownloading(key);
    try {
      await downloadBackupFromApi(url, filename);
      pushToast(`Downloaded ${label}`);
    } catch (err) {
      pushToast(formatErrorMessage(err, `Failed to download ${label}`), "destructive");
    } finally {
      setDownloading(null);
    }
  };

  const [restoring, setRestoring] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);

  const handleRestoreSqlite = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const confirmed = await askToConfirm({
      title: `Restore the database from "${file.name}"?`,
      body: "This replaces the current database. A timestamped .bak rollback copy is saved first.",
      confirmLabel: "Restore",
      danger: true,
    });
    if (!confirmed) return;
    setRestoring(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const data = await api.post<{ rollback_backup?: string }>(
        "/api/v1/backup/restore-sqlite",
        fd
      );
      pushToast(
        data?.rollback_backup
          ? `SQLite backup restored (rollback saved to ${data.rollback_backup}). Restart server to reload connections.`
          : "SQLite backup restored! Restart server to reload connections."
      );
      void queryClient.invalidateQueries();
    } catch (err) {
      pushToast(formatErrorMessage(err, "Failed to restore SQLite backup"), "destructive");
    } finally {
      setRestoring(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFilename(file.name);
    setImportFormat(file.name.toLowerCase().endsWith(".json") ? "json" : "yaml");
    try {
      const text = await file.text();
      setImportContent(text);
      setImportError(null);
    } catch {
      setImportContent("");
      setImportError("Could not read the selected file. Please check file permissions and try again.");
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importContent.trim()) {
      setImportError("Select a YAML or JSON configuration file first.");
      return;
    }
    if (!dryRun && importMode === "replace") {
      const ok = await askToConfirm({
        title: "Replace all connections?",
        body: "This replaces all existing servers, devices, roles, and access tokens with the contents of the uploaded file.",
        confirmLabel: "Replace all",
        danger: true,
      });
      if (!ok) return;
    }
    setImportError(null);
    importMutation.mutate({
      content: importContent,
      format: importFormat,
      mode: importMode,
      collision_policy: collisionPolicy,
      dry_run: dryRun,
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary text-foreground">
            <Database className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">
                Backup, Export &amp; Declarative Import
              </CardTitle>
              <InfoTooltip
                title="Declarative Config vs SQLite Snapshot"
                content="YAML/JSON exports exclude secret values so they are safe to version-control or share. SQLite backups capture the full gateway database state. Always keep Dry-run enabled first when importing to preview changes safely."
                side="top"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Export secret-free declarative gateway config (YAML/JSON), import
              with dry-run validation, or download a consistent SQLite snapshot.
            </p>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        <div className="space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Create Backup
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              size="sm"
              disabled={downloading !== null}
              onClick={() =>
                void handleDownload(
                  "full" as typeof downloading & string,
                  "/api/v1/backup/full-archive",
                  "openresearchstudio-full-backup.zip",
                  "Full archive"
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              {downloading === ("full" as string) ? "Archiving…" : "Download Full Backup (.zip)"}
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={downloading !== null}
              onClick={() =>
                void handleDownload(
                  "sqlite",
                  "/api/v1/backup/sqlite",
                  "openresearchstudio-backup.sqlite",
                  "SQLite backup"
                )
              }
            >
              <Database className="h-3.5 w-3.5" />
              {downloading === "sqlite" ? "Downloading…" : "SQLite Database"}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={downloading !== null}
              onClick={() =>
                void handleDownload(
                  "yaml",
                  "/api/v1/backup/export?format=yaml",
                  "openresearchstudio-config.yaml",
                  "YAML config"
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              {downloading === "yaml" ? "Exporting…" : "Export YAML"}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={downloading !== null}
              onClick={() =>
                void handleDownload(
                  "json",
                  "/api/v1/backup/export?format=json",
                  "openresearchstudio-config.json",
                  "JSON config"
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              {downloading === "json" ? "Exporting…" : "Export JSON"}
            </Button>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-border bg-muted/15">
          <button
            type="button"
            aria-expanded={restoreOpen}
            onClick={() => setRestoreOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground hover:bg-muted/30"
          >
            <span>
              {restoreOpen ? "▾" : "▸"} Restore or Import ORS Backup
            </span>
            <span className="text-muted-foreground">SQLite / YAML / JSON</span>
          </button>

          {restoreOpen && (
            <div className="space-y-4 border-t border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  Restore an OpenResearchStudio backup file. To import external Claude/Cursor/VS Code MCP configs, use{" "}
                  <a href="/servers?tab=import" className="font-medium text-primary hover:underline">
                    MCP Servers → Import
                  </a>
                  .
                </p>
                <label className="cursor-pointer">
                  <input
                    type="file"
                    accept=".db,.sqlite,.sqlite3,.bak"
                    className="hidden"
                    disabled={restoring}
                    onChange={(e) => void handleRestoreSqlite(e)}
                  />
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent">
                    <Upload className="h-3.5 w-3.5" />
                    {restoring ? "Restoring…" : "Restore SQLite Backup"}
                  </span>
                </label>
              </div>

              <form
                onSubmit={handleImportSubmit}
                className="space-y-4 rounded-lg border border-border bg-background p-4"
              >
          <div className="flex items-center gap-2 text-sm font-medium">
            <Upload className="h-4 w-4" />
            Import Declarative Config
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="space-y-1 sm:col-span-2">
              <label
                htmlFor="backup-import-file"
                className="text-xs font-medium text-muted-foreground"
              >
                Config File (.yaml, .yml, .json)
              </label>
              <input
                id="backup-import-file"
                type="file"
                accept=".yaml,.yml,.json"
                onChange={(e) => void handleFileChange(e)}
                className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-accent"
              />
              {importFilename && (
                <p className="font-mono text-xs text-muted-foreground">
                  Loaded: {importFilename}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="backup-import-format"
                className="text-xs font-medium text-muted-foreground"
              >
                Format
              </label>
              <select
                id="backup-import-format"
                value={importFormat}
                onChange={(e) =>
                  setImportFormat(e.target.value as "yaml" | "json")
                }
                className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="yaml">YAML</option>
                <option value="json">JSON</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="backup-import-mode"
                className="text-xs font-medium text-muted-foreground"
              >
                Mode
              </label>
              <select
                id="backup-import-mode"
                value={importMode}
                onChange={(e) =>
                  setImportMode(e.target.value as "merge" | "replace")
                }
                className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="merge">Merge</option>
                <option value="replace">Replace</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <label
                htmlFor="backup-collision-policy"
                className="text-xs font-medium text-muted-foreground"
              >
                Collision policy:
              </label>
              <select
                id="backup-collision-policy"
                value={collisionPolicy}
                onChange={(e) =>
                  setCollisionPolicy(
                    e.target.value as "replace" | "skip" | "rename"
                  )
                }
                className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="replace">Replace</option>
                <option value="skip">Skip</option>
                <option value="rename">Rename</option>
              </select>
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="rounded border-border"
              />
              Dry-run (validate without applying changes)
            </label>
          </div>

          {importError && (
            <p role="alert" className="text-xs text-destructive">
              {importError}
            </p>
          )}

          {importResult && (
            <div
              data-testid="backup-import-result"
              className="space-y-1.5 rounded-md border border-border bg-background p-3 text-xs"
            >
              <div className="flex items-center gap-2 font-medium">
                <span>
                  {importResult.dry_run ? "Dry-Run Summary" : "Import Applied"}
                </span>
                <Tag className="font-mono">
                  mode: {importResult.mode}
                </Tag>
              </div>
              <p className="font-mono text-muted-foreground">
                Servers: +{importResult.servers_added} / ~
                {importResult.servers_updated} · Machines: +
                {importResult.machines_added} / ~{importResult.machines_updated}{" "}
                · Agents: +{importResult.agents_added} / ~
                {importResult.agents_updated} · Rules:{" "}
                {importResult.rules_applied}
              </p>
              {importResult.missing_secrets.length > 0 && (
                <p className="text-status-degraded">
                  Missing secrets:{" "}
                  <span className="font-mono">
                    {importResult.missing_secrets.join(", ")}
                  </span>
                </p>
              )}
            </div>
          )}

          <Button
            type="submit"
            size="sm"
            disabled={importMutation.isPending}
          >
            {importMutation.isPending
              ? "Importing…"
              : dryRun
                ? "Validate Import (Dry Run)"
                : "Apply Import"}
          </Button>
        </form>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
