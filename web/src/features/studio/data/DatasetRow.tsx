import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { PRIVACY_TIER_LABELS, plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { formatBytes, type DatasetItem, type ProjectSummary } from "../studioApi";
import { projectsOf } from "./helpers";

export function DatasetRow({
  dataset,
  projects,
  showProjects,
  open,
  onToggle,
  scrollOnOpen,
  children,
}: {
  dataset: DatasetItem;
  projects: ProjectSummary[];
  showProjects: boolean;
  open: boolean;
  onToggle: () => void;
  scrollOnOpen: boolean;
  children?: ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const scrolled = useRef(false);
  useEffect(() => {
    if (!open || !scrollOnOpen || scrolled.current) return;
    scrolled.current = true;
    buttonRef.current?.scrollIntoView?.({ block: "start" });
  }, [open, scrollOnOpen]);

  const toCheck = dataset.phi_findings.filter(
    (f) => f.severity === "high" && (!f.disposition || f.disposition === "unreviewed")
  ).length;

  const linkedProjects = projectsOf(dataset, projects);

  return (
    <li>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          "flex w-full scroll-mt-20 items-start justify-between gap-3 px-3 py-3 text-left transition-colors hover:bg-muted",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          open && "bg-muted/50"
        )}
      >
        <span className="flex min-w-0 items-start gap-2.5">
          {open ? (
            <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="min-w-0 space-y-1">
            <span className="block break-words text-sm font-medium text-foreground">
              {dataset.name}
            </span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Tag>{PRIVACY_TIER_LABELS[dataset.privacy_tier] ?? dataset.privacy_tier}</Tag>
              <Tag>{plural(dataset.file_count, "file")}</Tag>
              <Tag>{formatBytes(dataset.size_bytes)}</Tag>
              {showProjects &&
                (linkedProjects.length > 0 ? (
                  linkedProjects.map((project) => <Tag key={project.id}>{project.name}</Tag>)
                ) : (
                  <Tag>No project</Tag>
                ))}
            </span>
          </span>
        </span>
        {toCheck > 0 && (
          <Status tone="danger" className="shrink-0 pt-0.5">
            {plural(toCheck, "finding")} to check
          </Status>
        )}
      </button>
      {children}
    </li>
  );
}
