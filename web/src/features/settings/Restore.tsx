import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { TextButton } from "@/components/ui/listParts";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import {
  downloadBackupFromApi,
  formatErrorMessage,
  type RestoreResponse,
} from "./utils";

export function Restore() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [downloadingDatabase, setDownloadingDatabase] = useState(false);
  const [result, setResult] = useState<RestoreResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const yes = await askToConfirm({
      title: `Go back to "${file.name}"?`,
      body: "Everything you changed since then is taken out of the studio. A copy of how it is now is kept on this computer.",
      confirmLabel: "Go back",
      danger: true,
    });
    if (!yes) return;
    setRestoring(true);
    setError(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const restored = await api.post<RestoreResponse>(
        "/api/v1/backup/restore-sqlite",
        fd
      );
      setResult(restored);
      void queryClient.invalidateQueries();
    } catch (err) {
      setError(formatErrorMessage(err, "Could not go back to that backup."));
    } finally {
      setRestoring(false);
    }
  };

  const handleDownloadDatabase = async () => {
    setDownloadingDatabase(true);
    try {
      await downloadBackupFromApi(
        "/api/v1/backup/sqlite",
        "openresearchstudio-backup.sqlite"
      );
    } catch (err) {
      pushToast(
        formatErrorMessage(err, "Could not download the database."),
        "destructive"
      );
    } finally {
      setDownloadingDatabase(false);
    }
  };

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">Go back to a backup</h2>
      <p className="text-sm text-muted-foreground">
        Choose a file that ends in .db. A backup has one inside, called state.db.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept=".db,.sqlite,.sqlite3,.bak"
          aria-label="Database file"
          className="sr-only"
          tabIndex={-1}
          disabled={restoring}
          onChange={(e) => void handleFileChange(e)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={restoring}
          onClick={() => fileInputRef.current?.click()}
        >
          Choose a database file
        </Button>
        <TextButton
          disabled={downloadingDatabase}
          onClick={() => void handleDownloadDatabase()}
        >
          Download only the database
        </TextButton>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {result && (
        <div role="status" className="space-y-1 text-sm">
          <p>Done. Restart the studio to finish.</p>
          {result.rollback_backup && (
            <p>
              The state before is kept in{" "}
              <span className="break-all font-mono">
                {result.rollback_backup}
              </span>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
