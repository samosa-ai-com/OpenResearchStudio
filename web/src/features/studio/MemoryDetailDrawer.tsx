import { createPortal } from "react-dom";
import {
  Archive,
  Bot,
  Brain,
  Check,
  RotateCcw,
  Trash2,
  User,
  X,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Status, Tag } from "@/components/ui/status";
import { useDialog } from "@/lib/useDialog";

export interface MemoryDrawerEntry {
  id: string;
  scope: "lab" | "project" | string;
  project_id: string | null;
  category: string;
  title: string;
  lesson: string;
  applies_when: string;
  tags: string[];
  status: "active" | "proposed" | "archived" | string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface MemoryDetailDrawerProps {
  entry: MemoryDrawerEntry | null;
  open: boolean;
  onClose: () => void;
  formatCategory: (value: string) => string;
  formatFullDate: (iso?: string) => string;
  onSetStatus: (id: string, status: "active" | "archived") => void;
  onDelete: (id: string) => void;
  isBusy?: boolean;
}

export function MemoryDetailDrawer({
  entry,
  open,
  onClose,
  formatCategory,
  formatFullDate,
  onSetStatus,
  onDelete,
  isBusy = false,
}: MemoryDetailDrawerProps) {
  const dialogRef = useDialog({ open: open && Boolean(entry), onClose });

  if (!open || !entry || typeof document === "undefined") return null;

  const isAgent = entry.created_by !== "human";
  const statusTone =
    entry.status === "active"
      ? "success"
      : entry.status === "proposed"
        ? "warning"
        : undefined;
  const statusLabel =
    entry.status === "active"
      ? "Active"
      : entry.status === "proposed"
        ? "Proposed"
        : "Archived";

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Memory details: ${entry.title}`}
      className="focus:outline-none fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-border bg-card text-card-foreground shadow-2xl">
        {/* Header */}
        <div className="border-b border-border bg-muted/20 px-6 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-2">
                <Brain className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <h2 className="text-base font-semibold leading-snug tracking-tight text-foreground">
                  {entry.title}
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Status tone={statusTone}>{statusLabel}</Status>
                <Tag>{entry.scope === "lab" ? "Lab-wide" : "Project"}</Tag>
                <Tag>{formatCategory(entry.category)}</Tag>
                <Tag>
                  {isAgent ? (
                    <Bot className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <User className="h-3 w-3" aria-hidden="true" />
                  )}
                  {isAgent ? `AI Agent · ${entry.created_by}` : "You"}
                </Tag>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close memory drawer"
              onClick={onClose}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Lesson / Guidance
            </h3>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
              {entry.lesson}
            </p>
          </div>

          {entry.applies_when && (
            <div className="rounded-lg border border-border bg-muted/35 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
              <span className="font-semibold text-foreground">Applies when: </span>
              {entry.applies_when}
            </div>
          )}

          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Tags
            </h3>
            {entry.tags && entry.tags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {entry.tags.map((tag) => (
                  <Tag key={tag}>#{tag}</Tag>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">No tags</p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 border-t border-border pt-3 text-xs text-muted-foreground sm:grid-cols-2">
            <div>
              <span className="font-medium text-foreground">Created: </span>
              <span className="tabular-nums">{formatFullDate(entry.created_at) || "—"}</span>
            </div>
            <div>
              <span className="font-medium text-foreground">Updated: </span>
              <span className="tabular-nums">
                {formatFullDate(entry.updated_at || entry.created_at) || "—"}
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/25 px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {entry.status === "proposed" && (
              <Button
                type="button"
                size="sm"
                disabled={isBusy}
                onClick={() => onSetStatus(entry.id, "active")}
                className="gap-1.5"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Approve
              </Button>
            )}
            {entry.status === "active" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={() => onSetStatus(entry.id, "archived")}
                className="gap-1.5"
              >
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                Archive
              </Button>
            )}
            {entry.status === "archived" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={() => onSetStatus(entry.id, "active")}
                className="gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Restore
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isBusy}
              onClick={async () => {
                const ok = await askToConfirm({
                  title: `Delete memory "${entry.title}"?`,
                  body: "This removes the memory entry permanently.",
                  confirmLabel: "Delete",
                  danger: true,
                });
                if (ok) {
                  onDelete(entry.id);
                }
              }}
              className="gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete
            </Button>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default MemoryDetailDrawer;
