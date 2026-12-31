import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import {
  formatRelativeTime,
  targetHrefForActivity,
  type RecentActivityItem,
} from "../useLiveStudioStatus";

const OUTCOMES = {
  ok: { Icon: CheckCircle2, className: "text-success", label: "Done" },
  denied: { Icon: AlertTriangle, className: "text-warning", label: "Not allowed" },
  failed: { Icon: XCircle, className: "text-danger", label: "Failed" },
};

/** The last things agents did. Nothing at all until there is something to show. */
export function RecentActivity({ items }: { items: RecentActivityItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="recent-activity-title" className="space-y-2">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="recent-activity-title" className="text-sm font-medium text-muted-foreground">
          Recent agent activity
        </h2>
        <Link
          to="/logs"
          className="rounded-sm text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Full log
        </Link>
      </div>
      <ul>
        {items.slice(0, 4).map((item) => {
          const outcome =
            item.status === "ok" || item.status === "denied"
              ? OUTCOMES[item.status]
              : OUTCOMES.failed;
          return (
            <li key={item.call_id}>
              <Link
                to={targetHrefForActivity(item)}
                className="-mx-2 flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <outcome.Icon
                  className={`h-3.5 w-3.5 shrink-0 ${outcome.className}`}
                  aria-label={outcome.label}
                />
                <span className="min-w-0 flex-1 truncate text-foreground">{item.action_label}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {formatRelativeTime(item.ts)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
