import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { askToConfirm } from "@/components/ui/ask";
import { LoadError } from "@/components/ui/listParts";
import { Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { formatRelativeTime } from "@/features/clients/utils";
import { fullLocalTime } from "@/features/logs/utils";
import { studioApi } from "../studioApi";
import type { CommitDetail, CommitRow } from "./types";

/** Only the changed files: who and when is already in the row. */
function changedFiles(stat: string): string {
  const lines = stat.split("\n").filter((line) => /\s\|\s|files? changed/.test(line));
  return lines.length > 0 ? lines.map((line) => line.trim()).join("\n") : stat;
}

export function RecordCommit({
  slug,
  commit,
  onChanged,
}: {
  slug: string;
  commit: CommitRow;
  onChanged: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailQ = useQuery({
    queryKey: ["studio", "commit", slug, commit.sha],
    enabled: expanded,
    queryFn: () => studioApi.get<CommitDetail>(`/projects/${slug}/commits/${commit.sha}`),
  });
  const revertM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/commits/${commit.sha}/revert`),
    onSuccess: () => {
      pushToast("Change undone");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <li className="space-y-1 py-2.5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-60 space-y-1">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="block w-full break-words rounded-sm text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {commit.subject}
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Tag>{commit.agent_role === "human" ? "You" : commit.agent_role}</Tag>
            <Tag>
              <time dateTime={commit.date} title={fullLocalTime(commit.date)}>
                {formatRelativeTime(commit.date)}
              </time>
            </Tag>
          </div>
        </div>
        <ActionsMenu
          label={`Actions for ${commit.subject}`}
          actions={[
            {
              label: "Undo this change",
              Icon: RotateCcw,
              danger: true,
              onSelect: () => {
                void askToConfirm({
                  title: "Undo this change?",
                  body: `“${commit.subject}”: a new change is added; the old one stays in the history.`,
                  confirmLabel: "Undo",
                  danger: true,
                }).then((confirmed) => {
                  if (confirmed) revertM.mutate();
                });
              },
            },
          ]}
        />
      </div>
      {expanded && (
        <div className="space-y-1 pb-2 text-sm text-muted-foreground">
          <Tag className="w-fit font-mono">{commit.short_sha}</Tag>
          {detailQ.isPending ? (
            <p>Loading…</p>
          ) : detailQ.isError ? (
            <LoadError
              what="the changed files"
              error={detailQ.error}
              onRetry={() => void detailQ.refetch()}
            />
          ) : detailQ.data.stat ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
              {changedFiles(detailQ.data.stat)}
            </pre>
          ) : (
            <p>No list of changed files is available.</p>
          )}
        </div>
      )}
    </li>
  );
}
