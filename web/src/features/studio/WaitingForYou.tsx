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
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1.5 text-xs tabular-nums", className)}>
      {links.map(({ key, label, href, urgent }) => (
        <li key={key}>
          <Link
            to={href}
            onClick={onNavigate}
            className={cn(factLinkClass, urgent ? "text-foreground" : "text-muted-foreground")}
          >
            {label}
          </Link>
        </li>
      ))}
    </ul>
  );
}
