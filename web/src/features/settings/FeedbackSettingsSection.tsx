import { Link } from "react-router-dom";
import { ExternalLink, Eye, MessageSquarePlus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FeedbackForm, GITHUB_ISSUES_URL } from "@/features/feedback";

export function FeedbackSettingsSection() {
  return (
    <Card data-testid="feedback-settings-section">
      <CardHeader className="pb-4">
        <div className="flex items-start gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-600/15 text-teal-700 dark:bg-teal-400/18 dark:text-teal-300">
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <CardTitle className="text-base">Send Feedback</CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Help shape OpenResearchStudio — share bug reports, UX friction, feature
              requests, or demand for Zero-Data-Retention and HIPAA/BAA endpoints directly
              with the maintainers.
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <FeedbackForm surface="settings" showCancel={false} />
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
          <span>
            Want to inspect what optional anonymous telemetry is collected or turn it off?
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/settings?tab=privacy"
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Privacy &amp; Telemetry</span>
            </Link>
            <a
              href={GITHUB_ISSUES_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>Public Issue Tracker</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
