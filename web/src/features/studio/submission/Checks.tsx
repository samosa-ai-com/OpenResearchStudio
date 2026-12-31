import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { askForText } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { joinWords, plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import {
  auditEntries,
  auditorLabel,
  findingSentence,
  leaveFindingPath,
  runChecksPath,
} from "./labels";
import type { AuditorFinding, AuditorResult, WaiveFindingInput } from "./types";

function FindingItems({
  slug,
  auditorName,
  findings,
  onLeave,
}: {
  slug: string;
  auditorName: string;
  findings: AuditorFinding[];
  onLeave: (finding: AuditorFinding, rationale: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? findings : findings.slice(0, 5);
  const remaining = findings.length - shown.length;

  return (
    <div className="space-y-1">
      {shown.map((finding, index) => {
        const sentence = findingSentence(finding);
        const found = finding.reported ?? finding.actual;
        return (
          <div
            key={index}
            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-1.5"
          >
            <div className="min-w-0 flex-1 basis-60 space-y-1">
              {sentence && <p className="break-words text-sm text-foreground">{sentence}</p>}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {finding.file && (
                  <Link
                    to={`/projects/${slug}/files?path=${encodeURIComponent(finding.file)}`}
                    className={cn(factLinkClass, "break-words text-sm text-foreground")}
                  >
                    {finding.file}
                    {finding.line !== undefined ? `, line ${finding.line}` : ""}
                  </Link>
                )}
                {finding.citation_key && <Tag className="font-mono">{finding.citation_key}</Tag>}
                {finding.expected !== undefined && found !== undefined && (
                  <Tag>
                    Expected {String(finding.expected)}, found {String(found)}
                  </Tag>
                )}
              </div>
              {finding.excerpt && (
                <p className="break-words font-mono text-xs text-muted-foreground">
                  {finding.excerpt}
                </p>
              )}
            </div>
            {finding.finding_hash && auditorName !== "phi_scanner" && (
              <TextButton
                onClick={() => {
                  void askForText({
                    title: "Leave this as it is?",
                    body: sentence,
                    confirmLabel: "Leave it",
                    input: { label: "Why?", required: true },
                  }).then((rationale) => {
                    if (!rationale) return;
                    onLeave(finding, rationale);
                  });
                }}
              >
                Leave it as it is
              </TextButton>
            )}
          </div>
        );
      })}
      {remaining > 0 && (
        <TextButton onClick={() => setShowAll(true)}>Show {remaining} more</TextButton>
      )}
    </div>
  );
}

export function Checks({ slug }: { slug: string }) {
  // The last results stay in view while the checks run again.
  const [audit, setAudit] = useState<AuditorResult | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const auditM = useMutation({
    mutationFn: () => studioApi.post<AuditorResult>(runChecksPath(slug)),
    onSuccess: setAudit,
  });

  const waiveM = useMutation({
    mutationFn: ({ auditorName, findingHash, rationale }: WaiveFindingInput) =>
      studioApi.post(leaveFindingPath(slug), {
        auditor_name: auditorName,
        finding_hash: findingHash,
        rationale,
      }),
    onSuccess: () => {
      // The finding goes away with the new results, and its button with it.
      sectionRef.current?.focus();
      auditM.mutate();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const buttonLabel = auditM.isPending ? "Checking..." : audit ? "Run again" : "Run the checks";

  const entries = audit ? auditEntries(audit) : [];
  const found = entries
    .filter((entry) => entry.result.findings.length > 0 || !entry.result.passed)
    .sort((a, b) => Number(a.result.passed) - Number(b.result.passed));
  const passedNames = entries
    .filter((entry) => !found.includes(entry))
    .map((entry) => auditorLabel(entry.name));
  const waived = entries.flatMap((entry) =>
    (entry.result.waived_findings ?? []).map((finding) => ({
      auditorName: entry.name,
      finding,
    }))
  );
  const total = entries.length;

  const handleLeave = (auditorName: string, finding: AuditorFinding, rationale: string) => {
    if (!finding.finding_hash) return;
    waiveM.mutate({
      auditorName,
      findingHash: finding.finding_hash,
      rationale,
    });
  };

  return (
    <section
      ref={sectionRef}
      aria-labelledby="checks-title"
      tabIndex={-1}
      className="focus:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <h2 id="checks-title" className="text-base font-semibold">
          Checks
        </h2>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-disabled={auditM.isPending}
          onClick={() => {
            if (!auditM.isPending) auditM.mutate();
          }}
        >
          {buttonLabel}
        </Button>
      </div>

      {auditM.isError ? (
        <LoadError what="the results" error={auditM.error} onRetry={() => auditM.mutate()} />
      ) : !audit ? (
        <p className="text-sm text-muted-foreground">
          Six automatic checks before you submit: citations, numbers, data, patient data, style and
          the version for AI readers.
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-foreground">
            {found.length === 0
              ? `Nothing found. All ${total} checks passed.`
              : `${found.length} of ${total} checks found something`}
          </p>

          {found.length > 0 && (
            <ul
              aria-label="Results of the checks"
              className="divide-y divide-border border-y border-border"
            >
              {found.map(({ name, result }) => (
                <li key={name} className="space-y-1 py-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="break-words text-sm font-medium text-foreground">
                      {auditorLabel(name)}
                    </span>
                    <Status tone={result.passed ? "warning" : "danger"}>
                      {result.findings.length > 0
                        ? plural(result.findings.length, "problem")
                        : "Not passed"}
                    </Status>
                  </div>
                  <FindingItems
                    slug={slug}
                    auditorName={name}
                    findings={result.findings}
                    onLeave={(finding, rationale) => handleLeave(name, finding, rationale)}
                  />
                </li>
              ))}
            </ul>
          )}

          {passedNames.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Nothing found by: {joinWords(passedNames)}.
            </p>
          )}

          {waived.length > 0 && (
            <Fold title="Left as they are" hint={String(waived.length)}>
              <ul className="divide-y divide-border border-y border-border">
                {waived.map(({ auditorName, finding }, index) => (
                  <li key={index} className="space-y-1 py-2">
                    <Tag>{auditorLabel(auditorName)}</Tag>
                    <p className="break-words text-sm text-foreground">
                      {findingSentence(finding)}
                    </p>
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </div>
      )}
    </section>
  );
}
