import { useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Eye,
  EyeOff,
  Languages,
  Lock,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { agentPrompts } from "./agentPrompts";
import { useDialog } from "@/lib/useDialog";
import { studioApi } from "./studioApi";

export interface SkillDetailMeta {
  name?: string;
  description?: string;
  domain?: string;
  category?: string;
  language?: string;
  license?: string;
  source_repo?: string;
  audit_status?: string;
  precedence?: number;
  enabled?: boolean;
  is_core?: boolean;
  rigidity?: string;
  origin?: string;
}

export interface SkillDetailDrawerProps {
  skillId: string | null;
  open: boolean;
  onClose: () => void;
  onToggleEnabled?: (skillId: string, nextEnabled: boolean) => void;
  togglingEnabled?: boolean;
  initialMeta?: SkillDetailMeta;
}

interface SkillLoadResponse extends SkillDetailMeta {
  id: string;
  name: string;
  section?: string | null;
  truncated?: boolean;
  content: string;
}

function formatLanguageLabel(lang?: string): string {
  const code = (lang ?? "en").trim().toLowerCase();
  if (!code || code === "en") return "EN";
  return `${code.toUpperCase()} (Non-English)`;
}

function isSafeHref(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Pure-TS safe inline markdown renderer (never injects raw HTML).
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex =
    /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|\[[^\]]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="rounded border border-border/70 bg-muted px-1 py-0.5 font-mono text-xs text-foreground"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={key} className="font-semibold text-foreground">
          {renderInline(token.slice(2, -2), `${key}-b`)}
        </strong>
      );
    } else if (
      (token.startsWith("*") && token.endsWith("*")) ||
      (token.startsWith("_") && token.endsWith("_"))
    ) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), `${key}-i`)}
        </em>
      );
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (linkMatch && isSafeHref(linkMatch[2])) {
        nodes.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2 hover:opacity-80"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Pure-TS structured markdown renderer supporting headings, bullet/numbered lists,
 * fenced code blocks, blockquotes, horizontal rules, bold, italic, and inline code.
 */
function SafeMarkdown({ content, fullWidth = false }: { content: string; fullWidth?: boolean }) {
  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const elements: ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = /^```([^\s`]*)\s*$/.exec(line.trimStart());
      if (fenceMatch) {
        const lang = fenceMatch[1];
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        elements.push(
          <div key={`code-${i}`} className="my-3 overflow-hidden rounded-lg border border-border bg-muted/60">
            {lang && (
              <div className="border-b border-border bg-muted/80 px-3 py-1 font-mono text-xs uppercase tracking-wider text-muted-foreground">
                {lang}
              </div>
            )}
            <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
              <code>{codeLines.join("\n")}</code>
            </pre>
          </div>
        );
        continue;
      }

      // Blank line or standalone HTML anchor tag (<a id="..."></a>)
      if (!line.trim() || /^\s*<a\s+[^>]*>\s*<\/a>\s*$/i.test(line)) {
        i++;
        continue;
      }

      // Horizontal rule
      if (/^(\s*[-*_]\s*){3,}$/.test(line)) {
        elements.push(<hr key={`hr-${i}`} className="my-4 border-border" />);
        i++;
        continue;
      }

      // Headings
      const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const text = headingMatch[2].trim();
        const headingKey = `h-${i}`;
        if (level === 1) {
          elements.push(
            <h3
              key={headingKey}
              className="mt-5 mb-2 border-b border-border pb-1.5 text-lg font-semibold tracking-tight text-foreground first:mt-0"
            >
              {renderInline(text, headingKey)}
            </h3>
          );
        } else if (level === 2) {
          elements.push(
            <h4
              key={headingKey}
              className="mt-5 mb-1.5 text-base font-semibold tracking-tight text-foreground first:mt-0"
            >
              {renderInline(text, headingKey)}
            </h4>
          );
        } else {
          elements.push(
            <h5
              key={headingKey}
              className="mt-4 mb-1 text-sm font-semibold text-foreground first:mt-0"
            >
              {renderInline(text, headingKey)}
            </h5>
          );
        }
        i++;
        continue;
      }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        elements.push(
          <blockquote
            key={`bq-${i}`}
            className="my-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
          >
            {renderInline(quoteLines.join(" "), `bq-${i}`)}
          </blockquote>
        );
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
          i++;
        }
        elements.push(
          <ul
            key={`ul-${i}`}
            className="my-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-foreground/90"
          >
            {items.map((item, itemIdx) => (
              <li key={itemIdx}>{renderInline(item, `ul-${i}-${itemIdx}`)}</li>
            ))}
          </ul>
        );
        continue;
      }

      // Ordered list
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ""));
          i++;
        }
        elements.push(
          <ol
            key={`ol-${i}`}
            className="my-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-foreground/90"
          >
            {items.map((item, itemIdx) => (
              <li key={itemIdx}>{renderInline(item, `ol-${i}-${itemIdx}`)}</li>
            ))}
          </ol>
        );
        continue;
      }

      // Paragraph
      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !/^(#{1,6}\s+|```|\s*[-*+]\s+|\s*\d+[.)]\s+|\s*>\s?|(\s*[-*_]\s*){3,}$)/.test(
          lines[i]
        )
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      elements.push(
        <p
          key={`p-${i}`}
          className={
            fullWidth
              ? "my-2 text-xs leading-relaxed text-foreground/90"
              : "my-2 max-w-[70ch] text-xs leading-relaxed text-foreground/90"
          }
        >
          {renderInline(paraLines.join(" "), `p-${i}`)}
        </p>
      );
    }

    return elements;
  }, [content, fullWidth]);

  return <div className="space-y-1">{blocks}</div>;
}

export function SkillDetailDrawer({
  skillId,
  open,
  onClose,
  onToggleEnabled,
  togglingEnabled = false,
  initialMeta,
}: SkillDetailDrawerProps) {
  const [expanded, setExpanded] = useState(false);

  const dialogRef = useDialog({ open: open && Boolean(skillId), onClose });

  const detailQuery = useQuery({
    queryKey: ["studio", "skill-detail", skillId],
    queryFn: () =>
      studioApi.get<SkillLoadResponse>(
        `/skills/${encodeURIComponent(skillId!)}?max_chars=24000`
      ),
    enabled: open && Boolean(skillId),
    retry: 0,
    staleTime: 30_000,
  });

  if (!open || !skillId || typeof document === "undefined") return null;

  const data = detailQuery.data;
  const meta = {
    name: data?.name ?? initialMeta?.name ?? skillId,
    description: data?.description ?? initialMeta?.description,
    domain: data?.domain ?? initialMeta?.domain,
    category: data?.category ?? initialMeta?.category,
    language: data?.language ?? initialMeta?.language ?? "en",
    license: data?.license ?? initialMeta?.license,
    source_repo: data?.source_repo ?? initialMeta?.source_repo,
    audit_status: data?.audit_status ?? initialMeta?.audit_status,
    precedence: data?.precedence ?? initialMeta?.precedence,
    enabled:
      typeof data?.enabled === "boolean"
        ? data.enabled
        : typeof initialMeta?.enabled === "boolean"
          ? initialMeta.enabled
          : true,
    is_core:
      typeof data?.is_core === "boolean"
        ? data.is_core
        : Boolean(initialMeta?.is_core),
    rigidity: data?.rigidity ?? initialMeta?.rigidity,
    origin: data?.origin ?? initialMeta?.origin,
  };

  const isNonEnglish = meta.language.trim().toLowerCase() !== "en";
  const auditVariant =
    meta.audit_status === "verified"
      ? "success"
      : meta.audit_status === "quarantined"
        ? "danger"
        : "warning";

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Skill details: ${meta.name}`}
      className="focus:outline-none fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={
          expanded
            ? "flex h-full w-full max-w-none flex-col border-l border-border bg-card text-card-foreground shadow-2xl"
            : "flex h-full w-full max-w-3xl flex-col border-l border-border bg-card text-card-foreground shadow-2xl"
        }
      >
        {/* Header */}
        <div className="border-b border-border bg-muted/20 px-6 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Sparkles className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <h2 className="truncate text-base font-semibold tracking-tight">
                  {meta.name}
                </h2>
                {meta.is_core && (
                  <Status
                    tone="info"
                    title="Built-in OpenResearchStudio methodology skill — always stays active across all projects."
                  >
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    Core · Always On
                  </Status>
                )}
                {!meta.enabled && !meta.is_core && (
                  <Tag>
                    Ignored
                  </Tag>
                )}
              </div>
              {meta.description && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {meta.description}
                </p>
              )}
              <code className="block truncate font-mono text-xs text-muted-foreground">
                {skillId}
              </code>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={expanded ? "Restore drawer width" : "Expand skill drawer fullscreen"}
                title={expanded ? "Restore drawer width" : "Expand fullscreen"}
                onClick={() => setExpanded((e) => !e)}
              >
                {expanded ? (
                  <Minimize2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Maximize2 className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close skill drawer"
                onClick={onClose}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Metadata badges */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {meta.domain && <Tag>{meta.domain}</Tag>}
            {meta.category && <Tag>{meta.category}</Tag>}
            <Tag>
              <Languages className="h-3 w-3" aria-hidden="true" />
              {formatLanguageLabel(meta.language)}
            </Tag>
            {meta.audit_status && (
              <Status tone={auditVariant}>
                {meta.audit_status === "verified" ? (
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                )}
                {meta.audit_status}
              </Status>
            )}
            {meta.license && <Tag>{meta.license}</Tag>}
            {meta.source_repo && (
              <Tag className="font-mono">
                {meta.source_repo}
              </Tag>
            )}
            {typeof meta.precedence === "number" && (
              <Tag className="font-mono tabular-nums">
                precedence {meta.precedence}
              </Tag>
            )}
            {meta.rigidity && <Tag>{meta.rigidity}</Tag>}
          </div>

          {onToggleEnabled && (
            <div className="mt-3 flex items-center gap-2">
              {meta.is_core ? (
                <div className="inline-flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled
                    className="cursor-not-allowed opacity-80"
                  >
                    <Lock className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                    <span>Core Skill · Always Active</span>
                  </Button>
                  <InfoTooltip
                    title="Core Studio Methodology Skill"
                    content="This built-in OpenResearchStudio methodology skill always stays active across all projects and cannot be disabled."
                  />
                </div>
              ) : (
                <Button
                  type="button"
                  variant={meta.enabled ? "outline" : "secondary"}
                  size="sm"
                  disabled={togglingEnabled}
                  onClick={() => onToggleEnabled(skillId, !meta.enabled)}
                >
                  {meta.enabled ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{togglingEnabled ? "Updating..." : "Ignore in Catalog"}</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{togglingEnabled ? "Updating..." : "Enable in Catalog"}</span>
                    </>
                  )}
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {detailQuery.isPending ? (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/6" />
            </div>
          ) : detailQuery.isError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="space-y-2">
                  <p className="font-medium">Unable to load skill content</p>
                  <p className="text-destructive/90">
                    {detailQuery.error instanceof Error
                      ? detailQuery.error.message
                      : "The skill file could not be read or is quarantined."}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void detailQuery.refetch()}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {data?.truncated && (
                <div className="mb-4 flex items-start gap-2 rounded-lg border border-warning-fill/40 bg-warning-fill/10 px-3 py-2 text-xs text-status-degraded">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    This preview was truncated at 24,000 characters. Ask your agent to load specific sections with <code className="font-mono">studio__skills_load</code>.
                  </span>
                </div>
              )}
              <SafeMarkdown content={data?.content ?? ""} fullWidth={expanded} />
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/25 px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <AgentPromptButton
              prompt={agentPrompts.useSkill(skillId, meta.name)}
              label="Copy Prompt to Use Skill"
            />
            {isNonEnglish && (
              <AgentPromptButton
                prompt={agentPrompts.translateSkillToEnglish(skillId, meta.name)}
                label="Translate to English via Agent"
                variant="secondary"
              />
            )}
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default SkillDetailDrawer;
