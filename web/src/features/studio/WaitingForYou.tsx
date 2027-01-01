import { Link } from "react-router-dom";
import { factLinkClass } from "@/components/ui/status";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { waitingForYou, type LiveStudioStatusResponse } from "./useLiveStudioStatus";

/** The parts of the inbox total as links to their inbox tabs, then what is open but not urgent. */
export function WaitingBreakdown({
  status,
  onNavigate,
  className,
}: {
  status: LiveStudioStatusResponse;
  onNavigate?: () => void;
  className?: string;
}) {
  const { items } = waitingForYou(status);
  const { open_comments, open_comments_by_project, proposed_memories } = status.attention;
  const commentsProject = open_comments_by_project?.[0]?.project_slug;
  const links = [
    ...items.map(({ key, label, href }) => ({ key, label, href, urgent: true })),
    ...(open_comments > 0
      ? [
          {
            key: "comments",
            label: plural(open_comments, "open comment"),
            href: commentsProject
              ? `/projects/${encodeURIComponent(commentsProject)}/files`
              : "/inbox?tab=alerts",
            urgent: false,
          },
        ]
      : []),
    ...(proposed_memories > 0
      ? [
          {
            key: "memories",
            label: plural(proposed_memories, "proposed memory", "proposed memories"),
            href: "/hub?tab=memory",
            urgent: false,
          },
        ]
      : []),
  ];
  if (links.length === 0) return null;
  const urgentLinks = links.filter((l) => l.urgent);
  const infoLinks = links.filter((l) => !l.urgent);
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs tabular-nums", className)}>
      {urgentLinks.length > 0 && (
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {urgentLinks.map(({ key, label, href }) => (
            <li key={key}>
              <Link
                to={href}
                onClick={onNavigate}
                className={cn(factLinkClass, "font-medium text-warning")}
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {urgentLinks.length > 0 && infoLinks.length > 0 && (
        <span aria-hidden="true" className="h-3 w-px bg-border" />
      )}
      {infoLinks.length > 0 && (
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {infoLinks.map(({ key, label, href }) => (
            <li key={key}>
              <Link
                to={href}
                onClick={onNavigate}
                className={cn(factLinkClass, "text-muted-foreground hover:text-foreground")}
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
