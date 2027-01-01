import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Trash2 } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { safeExternalHref } from "@/lib/urls";
import { pushToast } from "@/components/ui/toast";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { Field } from "@/features/studio/pipeline/Field";
import { Input } from "@/components/ui/input";
import { studioApi } from "../studioApi";
import type { TemplateItem, TemplatesResponse } from "./types";

export function Templates({
  slug,
  chosenJournalName,
  onFocusFallback,
}: {
  slug: string;
  chosenJournalName: string;
  onFocusFallback: () => void;
}) {
  const qc = useQueryClient();
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [journal, setJournal] = useState(chosenJournalName);
  const [whereToGet, setWhereToGet] = useState("");

  useEffect(() => {
    setJournal((current) => current || chosenJournalName);
  }, [chosenJournalName]);

  const templatesQ = useQuery({
    queryKey: ["studio", "templates", slug],
    queryFn: () => studioApi.get<TemplatesResponse>(`/projects/${slug}/templates`),
  });

  // A template that is asked for is also listed in the Inbox.
  const refresh = () => {
    for (const key of [["templates", slug], ["human-requests"], ["live-status"]]) {
      void qc.invalidateQueries({ queryKey: ["studio", ...key] });
    }
  };

  const removeM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/projects/${slug}/templates/${id}`),
    onSuccess: () => {
      pushToast("Template removed");
      refresh();
      onFocusFallback();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const addToListM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/templates`, {
        journal_id: journal.toLowerCase().replace(/\s+/g, "_"),
        journal_name: journal,
        official_url: whereToGet,
      }),
    onSuccess: () => {
      pushToast("Added to the list");
      setWhereToGet("");
      refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const uploadFiles = async (id: string, files: File[]) => {
    if (files.length === 0 || uploadingId) return;
    setUploadingId(id);
    let added = 0;
    try {
      for (const file of files) {
        const data = new FormData();
        data.append("file", file);
        try {
          await studioApi.post(`/projects/${slug}/templates/${id}/upload`, data);
          added += 1;
        } catch (e) {
          pushToast(`Could not add ${file.name}: ${(e as Error).message}`, "destructive");
        }
      }
      if (added > 0) {
        pushToast(
          files.length === 1
            ? "Template added"
            : `Added ${added} of ${plural(files.length, "file")}`
        );
        refresh();
      }
    } finally {
      setUploadingId(null);
    }
  };

  const templates = templatesQ.data?.templates ?? [];

  return (
    <div className="space-y-4 pt-6">
      {templatesQ.isPending ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : templatesQ.isError ? (
        <LoadError
          what="the templates"
          error={templatesQ.error}
          onRetry={() => void templatesQ.refetch()}
        />
      ) : templates.length > 0 ? (
        <ul aria-label="Templates" className="divide-y divide-border border-y border-border">
          {templates.map((template: TemplateItem) => {
            const added = template.status === "uploaded";
            const uploading = uploadingId === template.id;
            return (
              <li
                key={template.id}
                className="py-3"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const files = Array.from(e.dataTransfer.files);
                  if (files.length > 0) void uploadFiles(template.id, files);
                }}
              >
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1 basis-60 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {safeExternalHref(template.official_url) ? (
                        <a
                          href={safeExternalHref(template.official_url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={cn(
                            factLinkClass,
                            "break-words text-sm font-medium text-foreground"
                          )}
                        >
                          {template.journal_name}
                        </a>
                      ) : (
                        <span className="break-words text-sm font-medium text-foreground">
                          {template.journal_name}
                        </span>
                      )}
                      {added ? <Tag>Added</Tag> : <Status tone="warning">Not there yet</Status>}
                    </div>
                    {added && (
                      <Link
                        to={`/projects/${slug}/files?dir=manuscript%2Ftemplate`}
                        className={cn(factLinkClass, "text-sm text-foreground")}
                      >
                        Open the files
                      </Link>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center rounded-md border border-border bg-transparent px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-within:ring-2 focus-within:ring-ring",
                        uploading && "pointer-events-none opacity-50"
                      )}
                    >
                      <input
                        type="file"
                        multiple
                        className="sr-only"
                        aria-label={`Add the template of ${template.journal_name}`}
                        disabled={uploading}
                        onChange={(e) => {
                          const files = Array.from(e.target.files ?? []);
                          if (files.length > 0) void uploadFiles(template.id, files);
                          e.target.value = "";
                        }}
                      />
                      <span>Add files</span>
                    </label>
                    <ActionsMenu
                      label={`Actions for ${template.journal_name}`}
                      actions={[
                        {
                          label: "Remove",
                          Icon: Trash2,
                          danger: true,
                          onSelect: () => removeM.mutate(template.id),
                        },
                      ]}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <Fold title="Ask for a template">
        <form
          aria-label="Ask for a template"
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (journal.trim() && !addToListM.isPending) addToListM.mutate();
          }}
        >
          <Field label="Journal">
            <Input value={journal} onChange={(e) => setJournal(e.target.value)} />
          </Field>
          <Field label="Where to get it">
            <Input value={whereToGet} onChange={(e) => setWhereToGet(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" disabled={!journal.trim() || addToListM.isPending}>
              Add to the list
            </Button>
          </div>
        </form>
      </Fold>
    </div>
  );
}
