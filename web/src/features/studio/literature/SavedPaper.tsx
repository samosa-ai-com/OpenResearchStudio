import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import {
  Ban,
  Bookmark,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  Layers,
  Trash2,
} from "lucide-react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { askToConfirm } from "@/components/ui/ask";
import { TextButton } from "@/components/ui/listParts";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import { purposeLabel, useLiteratureRefresh } from "./helpers";
import type { PaperRow } from "./types";

const PURPOSE_ACTIONS = [
  { value: "core-cited", label: "Mark as key paper", Icon: Bookmark },
  { value: "protocol-advisory", label: "Mark as methods paper", Icon: FlaskConical },
  { value: "background", label: "Mark as background", Icon: Layers },
  { value: "excluded", label: "Leave out", Icon: Ban },
] as const;

export function SavedPaper({
  slug,
  paper,
  onFocusGone,
}: {
  slug: string;
  paper: PaperRow;
  onFocusGone: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const refresh = useLiteratureRefresh(slug);
  const hasAbstract = Boolean(paper.abstract && paper.abstract.trim());
  const hasDetails = hasAbstract || Boolean(paper.doi);

  const leaveIfGone = () => {
    const row = rowRef.current;
    if (row && row.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) onFocusGone();
  };

  const patchM = useMutation({
    mutationFn: (purpose: string) =>
      studioApi.patch(`/projects/${slug}/papers/${paper.id}`, { purpose }),
    onSuccess: async () => {
      await refresh();
      leaveIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const removeM = useMutation({
    mutationFn: () => studioApi.del(`/projects/${slug}/papers/${paper.id}`),
    onSuccess: async () => {
      await refresh();
      leaveIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const fetchM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/papers/${paper.id}/fetch-pdf`, {}),
    onSuccess: async () => {
      pushToast("PDF saved");
      await refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const actions: MenuAction[] = [
    ...PURPOSE_ACTIONS.filter((action) => action.value !== paper.purpose).map((action) => ({
      label: action.label,
      Icon: action.Icon,
      onSelect: () => patchM.mutate(action.value),
    })),
    {
      label: "Remove from the project",
      Icon: Trash2,
      danger: true,
      onSelect: () => {
        void askToConfirm({
          title: "Remove this paper?",
          body: `${paper.title} Its PDF stays in the shared library.`,
          confirmLabel: "Remove",
          danger: true,
        }).then((confirmed) => {
          if (confirmed) removeM.mutate();
        });
      },
    },
  ];

  return (
    <li ref={rowRef} className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {hasDetails ? (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
                className="flex items-start gap-1 rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {expanded ? (
                  <ChevronDown
                    className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <ChevronRight
                    className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
                <span className="break-words text-sm font-medium text-foreground">
                  {paper.title}
                </span>
              </button>
            ) : (
              <span className="break-words text-sm font-medium text-foreground">{paper.title}</span>
            )}
            {paper.is_retracted && <Status tone="danger">Retracted</Status>}
          </div>
          <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", hasDetails && "pl-5")}>
            {paper.venue && <Tag>{paper.venue}</Tag>}
            {typeof paper.year === "number" && <Tag>{paper.year}</Tag>}
            <Tag>{purposeLabel(paper.purpose)}</Tag>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {paper.symlink_path ? (
            <Link
              to={`/projects/${slug}/files?path=${encodeURIComponent(paper.symlink_path)}`}
              className={cn(factLinkClass, "break-words text-sm")}
            >
              Open PDF
            </Link>
          ) : paper.oa_pdf_url ? (
            <TextButton disabled={fetchM.isPending} onClick={() => fetchM.mutate()}>
              {fetchM.isPending ? "Getting..." : "Get PDF"}
            </TextButton>
          ) : null}
          <ActionsMenu label={`Actions for ${paper.title}`} actions={actions} />
        </div>
      </div>
      {expanded && hasDetails && (
        <div className="space-y-1 pb-1 pl-5">
          {hasAbstract && (
            <p className="max-w-3xl whitespace-pre-line break-words text-sm text-muted-foreground">
              {paper.abstract}
            </p>
          )}
          {paper.doi && (
            <a
              href={`https://doi.org/${paper.doi}`}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(factLinkClass, "break-all text-sm")}
            >
              {paper.doi}
            </a>
          )}
        </div>
      )}
    </li>
  );
}
