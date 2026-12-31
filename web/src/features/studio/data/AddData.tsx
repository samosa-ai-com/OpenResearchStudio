import { useRef, useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { PRIVACY_TIER_LABELS, PRIVACY_TIER_NOTES, plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { LocalFsBrowserModal } from "../LocalFsBrowserModal";
import { Field, selectClass } from "../pipeline/Field";
import { studioApi, type DatasetItem, type ProjectSummary } from "../studioApi";
import { refreshDatasets } from "./helpers";
import { LocalImportDialog } from "./LocalImportDialog";
import type { LocalItem, PrivacyTier } from "./types";

interface UploadFailure {
  name: string;
  message: string;
}

export function AddData({
  projectSlug,
  projects,
}: {
  projectSlug?: string;
  projects: ProjectSummary[];
}) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [tier, setTier] = useState<PrivacyTier>("deidentified");
  const [dropActive, setDropActive] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [failed, setFailed] = useState<UploadFailure[]>([]);
  const [fsOpen, setFsOpen] = useState(false);
  const [pendingLocal, setPendingLocal] = useState<LocalItem | null>(null);

  const uploadM = useMutation({
    mutationFn: async ({ files, selectedTier }: { files: File[]; selectedTier: PrivacyTier }) => {
      let added = 0;
      const failures: UploadFailure[] = [];
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("name", file.name);
        fd.append("privacy_tier", selectedTier);
        if (projectSlug) fd.append("project_id", projectSlug);
        try {
          await studioApi.post<{ dataset: DatasetItem }>("/datasets/upload", fd);
          added += 1;
        } catch (e) {
          failures.push({
            name: file.name,
            message: e instanceof Error ? e.message : String(e),
          });
        }
      }
      return { added, failures };
    },
    onSuccess: ({ added, failures }) => {
      setFailed(failures);
      if (added > 0) pushToast(`Added ${plural(added, "file")}`);
      refreshDatasets(qc);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setPendingCount(0),
  });

  const sendFiles = (files: File[]) => {
    if (uploadM.isPending || files.length === 0) return;
    setFailed([]);
    setPendingCount(files.length);
    uploadM.mutate({ files, selectedTier: tier });
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDropActive(false);
    if (uploadM.isPending) return;
    sendFiles(Array.from(e.dataTransfer.files));
  };

  return (
    <section aria-label="Add data" className="space-y-3">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[18rem_minmax(0,1fr)] md:items-start">
        <div className="space-y-1">
          <Field label="Kind of data">
            <select
              value={tier}
              disabled={uploadM.isPending}
              onChange={(e) => setTier(e.target.value as PrivacyTier)}
              className={selectClass}
            >
              {Object.entries(PRIVACY_TIER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-xs text-muted-foreground">{PRIVACY_TIER_NOTES[tier]}</p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          data-testid="dataset-file-input"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) sendFiles(files);
            e.target.value = "";
          }}
        />

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploadM.isPending) setDropActive(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDropActive(false);
          }}
          onDrop={handleDrop}
          data-testid="dataset-dropzone"
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-dashed p-3 transition-colors",
            dropActive ? "border-primary bg-primary/8" : "border-border bg-background/60"
          )}
        >
          <p className="text-sm text-muted-foreground">
            {uploadM.isPending
              ? `Sending ${plural(pendingCount, "file")}...`
              : "Drop files here"}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={uploadM.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              Choose files
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploadM.isPending}
              onClick={() => setFsOpen(true)}
              data-testid="browse-local-btn"
            >
              Already on this computer
            </Button>
          </div>
        </div>
      </div>

      {failed.length > 0 && (
        <div role="alert" className="space-y-0.5 text-sm text-danger">
          {failed.map((failure, idx) => (
            <p key={idx}>
              {failure.name}: {failure.message}
            </p>
          ))}
        </div>
      )}

      <LocalFsBrowserModal
        open={fsOpen}
        onClose={() => setFsOpen(false)}
        onSelect={(entry) => {
          setFsOpen(false);
          setPendingLocal(entry);
        }}
      />

      {pendingLocal && (
        <LocalImportDialog
          item={pendingLocal}
          projects={projects}
          slug={projectSlug}
          initialTier={tier}
          onClose={() => setPendingLocal(null)}
        />
      )}
    </section>
  );
}
