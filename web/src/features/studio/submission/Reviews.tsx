import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";
import { severityLabel, verdictLabel } from "./labels";
import type { ReviewPacket, ReviewReport } from "./types";

interface RoleBlock {
  title: string;
  focus?: string;
  prompt?: string;
  report?: ReviewReport;
}

function blocksFor(packet: ReviewPacket): RoleBlock[] {
  const matched = new Set<string>();
  const roleBlocks: RoleBlock[] = packet.roles.map((role) => {
    const report = packet.reports.find(
      (item) =>
        (Boolean(role.role) && item.reviewer_role === role.role) ||
        item.reviewer_role === role.title
    );
    if (report) matched.add(report.id);
    return { title: role.title, focus: role.focus, prompt: role.prompt, report };
  });
  const extra: RoleBlock[] = packet.reports
    .filter((report) => !matched.has(report.id))
    .map((report) => ({
      title: report.reviewer_role.replace(/_/g, " "),
      report,
    }));
  return [...roleBlocks, ...extra];
}

export function Reviews({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const reviewsQ = useQuery({
    queryKey: ["studio", "reviews", slug],
    queryFn: () => studioApi.get<{ packets: ReviewPacket[] }>(`/projects/${slug}/reviews`),
  });

  const packetM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/reviews`),
    onSuccess: () => {
      pushToast("Round started");
      void qc.invalidateQueries({ queryKey: ["studio", "reviews", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const packets = [...(reviewsQ.data?.packets ?? [])].sort((a, b) => b.round_num - a.round_num);

  return (
    <section aria-labelledby="reviews-title" tabIndex={-1} className="focus:outline-none">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <h2 id="reviews-title" className="text-base font-semibold">
          Practice reviews
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.preparePeerReview(slug)}
            label="Ask your agent for a review"
            size="xs"
            testId="ask-agent-peer-review"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={packetM.isPending}
            onClick={() => packetM.mutate()}
          >
            Start a round
          </Button>
        </div>
      </div>
      <p className="pb-3 text-sm text-muted-foreground">
        Three AI reviewers read the manuscript. They cannot change it.
      </p>

      {reviewsQ.isPending ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : reviewsQ.isError ? (
        <LoadError
          what="the rounds"
          error={reviewsQ.error}
          onRetry={() => void reviewsQ.refetch()}
        />
      ) : packets.length === 0 ? (
        <p className="text-sm text-muted-foreground">No rounds yet.</p>
      ) : (
        <ul aria-label="Rounds" className="divide-y divide-border border-y border-border">
          {packets.map((packet) => {
            const open = expandedId === packet.id;
            return (
              <li key={packet.id}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setExpandedId(open ? null : packet.id)}
                  className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 py-3 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {open ? (
                    <ChevronDown
                      className="h-4 w-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <span className="text-sm font-medium text-foreground">
                    Round {packet.round_num}
                  </span>
                  <Tag>
                    {packet.reports.length} of {packet.roles.length} reviews in
                  </Tag>
                </button>

                {open && (
                  <div className="space-y-2 pb-3">
                    {blocksFor(packet).map((block, index) => (
                      <div key={index} className="space-y-2 border-t border-border pt-3">
                        <p className="break-words text-sm font-medium text-foreground">
                          {block.title}
                        </p>
                        {block.focus && (
                          <Fold title="What this reviewer looks at">
                            <p className="break-words text-sm text-muted-foreground">
                              {block.focus}
                            </p>
                          </Fold>
                        )}
                        {block.report ? (
                          <div className="space-y-2">
                            <Status tone={verdictLabel(block.report.verdict).tone}>
                              {verdictLabel(block.report.verdict).label}
                            </Status>
                            {block.report.summary && (
                              <p className="break-words text-sm text-muted-foreground">
                                {block.report.summary}
                              </p>
                            )}
                            {block.report.findings && block.report.findings.length > 0 && (
                              <ul className="divide-y divide-border border-y border-border">
                                {block.report.findings.map((finding, findingIndex) => {
                                  const text = finding.finding || finding.issue || finding.detail;
                                  const severity = finding.severity
                                    ? severityLabel(finding.severity)
                                    : null;
                                  return (
                                    <li key={findingIndex} className="space-y-1 py-2">
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                        {severity && (
                                          <Status tone={severity.tone}>{severity.label}</Status>
                                        )}
                                        {finding.section && <Tag>{finding.section}</Tag>}
                                      </div>
                                      {text && (
                                        <p className="break-words text-sm text-foreground">
                                          {text}
                                        </p>
                                      )}
                                      {finding.recommendation && (
                                        <p className="break-words text-sm text-muted-foreground">
                                          {finding.recommendation}
                                        </p>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={`Copy the instructions for ${block.title}`}
                            onClick={() => {
                              void copyToClipboard(block.prompt ?? "");
                            }}
                          >
                            Copy the instructions
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
