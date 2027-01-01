import type { MouseEvent, ReactNode } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { cn } from "@/lib/utils";
import { resolveProjectRef, tokenizeProjectFileRefs } from "./projectFileLinks";
import { useProjectFileIndex } from "./useProjectFileIndex";

const DEFAULT_LINK_CLASS =
  "font-mono break-words [overflow-wrap:anywhere] text-primary underline decoration-primary/45 underline-offset-2 transition-colors hover:decoration-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-xs";

const DEFAULT_MISSING_CLASS =
  "font-mono break-words [overflow-wrap:anywhere] text-muted-foreground underline decoration-dashed decoration-border underline-offset-2";

function SafeWorkspaceLink({
  href,
  title,
  className,
  stopPropagation,
  children,
}: {
  href: string;
  title: string;
  className: string;
  stopPropagation?: boolean;
  children: ReactNode;
}) {
  const inRouter = useInRouterContext();
  const handleClick = stopPropagation
    ? (e: MouseEvent<HTMLAnchorElement>) => {
        e.stopPropagation();
      }
    : undefined;

  if (inRouter) {
    return (
      <Link to={href} title={title} className={className} onClick={handleClick}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} title={title} className={className} onClick={handleClick}>
      {children}
    </a>
  );
}

export interface AutoLinkProjectFilesProps {
  slug?: string | null;
  text?: string | null;
  allowUniqueBasename?: boolean;
  className?: string;
  linkClassName?: string;
  stopPropagation?: boolean;
}

/**
 * Automatically hyperlinks existing project file/directory paths mentioned in
 * plain rendered text. Never links non-existent paths, URLs, DOIs, emails, or dates.
 */
export function AutoLinkProjectFiles({
  slug,
  text,
  allowUniqueBasename = true,
  className,
  linkClassName,
  stopPropagation = false,
}: AutoLinkProjectFilesProps) {
  const cleanSlug = slug?.trim() ?? "";
  const index = useProjectFileIndex(cleanSlug);

  if (!text) return null;
  if (!cleanSlug) {
    return className ? <span className={className}>{text}</span> : <>{text}</>;
  }

  const segments = tokenizeProjectFileRefs(text, cleanSlug, index, {
    allowUniqueBasename,
  });

  if (segments.length === 1 && segments[0].type === "text") {
    return className ? <span className={className}>{text}</span> : <>{text}</>;
  }

  const content = segments.map((seg, i) => {
    if (seg.type === "text") return <span key={i}>{seg.value}</span>;
    const title =
      seg.resolved.kind === "dir"
        ? `Open folder ${seg.resolved.path} in Files`
        : `Open ${seg.resolved.path}${seg.resolved.line ? ` (line ${seg.resolved.line})` : ""} in Files`;
    return (
      <SafeWorkspaceLink
        key={`${i}-${seg.resolved.path}`}
        href={seg.resolved.href}
        title={title}
        className={cn(DEFAULT_LINK_CLASS, linkClassName)}
        stopPropagation={stopPropagation}
      >
        {seg.raw}
      </SafeWorkspaceLink>
    );
  });

  return className ? <span className={className}>{content}</span> : <>{content}</>;
}

export interface ProjectFileLinkProps {
  slug?: string | null;
  path: string;
  label?: ReactNode;
  line?: number;
  forceExists?: boolean;
  showMissingState?: boolean;
  allowUniqueBasename?: boolean;
  className?: string;
  missingClassName?: string;
  stopPropagation?: boolean;
}

/**
 * Structured link for an explicit project artifact path (e.g., required gate
 * artifacts, auditor findings, bundle paths, KPI filenames).
 */
export function ProjectFileLink({
  slug,
  path,
  label,
  line,
  forceExists = false,
  showMissingState = true,
  allowUniqueBasename = true,
  className,
  missingClassName,
  stopPropagation = false,
}: ProjectFileLinkProps) {
  const cleanSlug = slug?.trim() ?? "";
  const index = useProjectFileIndex(cleanSlug);
  const display = label ?? path;

  if (!cleanSlug || !path) {
    return <span className={cn("font-mono", missingClassName)}>{display}</span>;
  }

  const resolved = resolveProjectRef(cleanSlug, path, index, {
    allowUniqueBasename,
    explicitLine: line,
  });

  if (resolved && (resolved.exists || forceExists)) {
    const title =
      resolved.kind === "dir"
        ? `Open folder ${resolved.path} in Files`
        : `Open ${resolved.path}${resolved.line ? ` (line ${resolved.line})` : ""} in Files`;
    return (
      <SafeWorkspaceLink
        href={resolved.href}
        title={title}
        className={cn(DEFAULT_LINK_CLASS, className)}
        stopPropagation={stopPropagation}
      >
        {display}
      </SafeWorkspaceLink>
    );
  }

  const isKnownMissing = index.ready && showMissingState;
  return (
    <span
      className={cn(
        isKnownMissing ? DEFAULT_MISSING_CLASS : "font-mono text-muted-foreground",
        missingClassName
      )}
      title={isKnownMissing ? `${path} — not created yet` : undefined}
    >
      {display}
    </span>
  );
}
