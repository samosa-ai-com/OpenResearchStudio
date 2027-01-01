import { Trash2 } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { factLinkClass, Tag } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import { safeExternalHref } from "@/lib/urls";
import { formatsWords } from "./labels";
import type { JournalSpec } from "./types";

export function JournalList({
  journals,
  targetJournalId,
  choosing,
  showMoreCount,
  onShowMore,
  onChoose,
  onDelete,
}: {
  journals: JournalSpec[];
  targetJournalId: string | null;
  choosing: boolean;
  showMoreCount: number;
  onShowMore: () => void;
  onChoose: (journal: JournalSpec) => void;
  onDelete: (journal: JournalSpec) => void;
}) {
  if (journals.length === 0) {
    return <p className="py-3 text-sm text-muted-foreground">No journals match.</p>;
  }
  return (
    <>
      <ul aria-label="Journals" className="divide-y divide-border border-y border-border">
        {journals.map((journal) => {
          const chosen = targetJournalId === journal.id;
          return (
            <li key={journal.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-60 space-y-1">
                  <p className="break-words text-sm font-medium text-foreground">{journal.name}</p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {journal.publisher && <Tag>{journal.publisher}</Tag>}
                    {journal.formats.length > 0 && <Tag>{formatsWords(journal.formats)}</Tag>}
                    <Tag>Abstract up to {journal.abstract_max_words} words</Tag>
                    {(() => {
                      const guidelinesHref = safeExternalHref(
                        journal.official_url || journal.author_guidelines_url
                      );
                      return guidelinesHref ? (
                        <a
                          href={guidelinesHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={cn(factLinkClass, "text-sm text-foreground")}
                        >
                          Author guidelines
                        </a>
                      ) : null;
                    })()}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {chosen ? (
                    <span className="text-sm text-muted-foreground">Chosen</span>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Choose ${journal.name}`}
                      disabled={choosing}
                      onClick={() => onChoose(journal)}
                    >
                      Choose
                    </Button>
                  )}
                  {journal.is_custom && (
                    <ActionsMenu
                      label={`Actions for ${journal.name}`}
                      actions={[
                        {
                          label: "Delete",
                          Icon: Trash2,
                          danger: true,
                          onSelect: () => onDelete(journal),
                        },
                      ]}
                    />
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {showMoreCount > 0 && (
        <div className="pt-2">
          <Button type="button" size="sm" variant="outline" onClick={onShowMore}>
            Show {showMoreCount} more
          </Button>
        </div>
      )}
    </>
  );
}
