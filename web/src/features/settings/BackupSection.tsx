import { useState } from "react";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { MoveConnections } from "./MoveConnections";
import { Restore } from "./Restore";
import { downloadBackupFromApi, formatErrorMessage } from "./utils";

export function BackupSection() {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadBackupFromApi(
        "/api/v1/backup/full-archive",
        "openresearchstudio-full-backup.zip"
      );
      pushToast("Downloaded the backup");
    } catch (err) {
      pushToast(
        formatErrorMessage(err, "Could not download the backup."),
        "destructive"
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-medium">Back up</h2>
          <Button
            type="button"
            size="sm"
            disabled={downloading}
            onClick={() => void handleDownload()}
          >
            {downloading ? "Preparing..." : "Download a backup"}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Your projects, skills, memory and settings in one .zip file. It can
          hold your secrets too, so keep it private.
        </p>
        <p className="text-sm text-muted-foreground">
          Not in it: the files of the Data page and saved papers.
        </p>
      </section>

      <Restore />
      <MoveConnections />
    </div>
  );
}
