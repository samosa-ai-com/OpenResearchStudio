import { useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { askToDiscard } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { PRIVACY_TIER_LABELS, PRIVACY_TIER_NOTES } from "@/lib/labels";
import { useDialog } from "@/lib/useDialog";
import { Field, selectClass } from "../pipeline/Field";
import { studioApi, type DatasetItem, type ProjectSummary } from "../studioApi";
import { refreshDatasets } from "./helpers";
import type { LocalItem, PrivacyTier, StorageMode } from "./types";

export function LocalImportDialog({
  item,
  projects,
  slug,
  initialTier,
  onClose,
}: {
  item: LocalItem;
  projects: ProjectSummary[];
  slug?: string;
  initialTier: PrivacyTier;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(item.name);
  const [project, setProject] = useState(slug ?? "");
  const [tier, setTier] = useState<PrivacyTier>(initialTier);
  const [mode, setMode] = useState<StorageMode>("link");

  const ingestM = useMutation({
    mutationFn: () =>
      studioApi.post<{ dataset: DatasetItem }>("/datasets/ingest-local", {
        local_path: item.path,
        name: name.trim() || item.name,
        project_id: project || null,
        privacy_tier: tier,
        mode,
      }),
    onSuccess: (res) => {
      pushToast(`Added ${res.dataset.name}`);
      refreshDatasets(qc);
      onClose();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const dialogRef = useDialog({
    open: true,
    onClose: () => {
      if (!ingestM.isPending) onClose();
    },
    closeOnEscape: !ingestM.isPending,
    confirmDiscard: askToDiscard,
  });

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Add from this computer"
      className="focus:outline-none fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !ingestM.isPending) onClose();
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-semibold">Add from this computer</h2>
            <p className="break-all font-mono text-xs text-muted-foreground">{item.path}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close"
            disabled={ingestM.isPending}
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-4 p-5">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>

          {!slug && (
            <Field label="Project">
              <select
                value={project}
                onChange={(e) => setProject(e.target.value)}
                className={selectClass}
              >
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <div className="space-y-1">
            <Field label="Kind of data">
              <select
                value={tier}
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

          <div className="space-y-1">
            <Field label="How to use it">
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as StorageMode)}
                className={selectClass}
              >
                <option value="link">Use it where it is</option>
                <option value="copy">Copy it into the studio</option>
              </select>
            </Field>
            <p className="text-xs text-muted-foreground">
              {mode === "link" ? "It takes no extra space." : "The original stays as it is."}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={ingestM.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={ingestM.isPending}
            onClick={() => ingestM.mutate()}
            data-testid="confirm-ingest-local-btn"
          >
            {ingestM.isPending ? "Adding..." : "Add"}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
