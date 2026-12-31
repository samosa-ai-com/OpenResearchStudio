import {
  Braces,
  Database,
  FileArchive,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Link2,
  Settings2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { FileKind } from "./fileTreeUtils";

const FOLDER_TINT: Record<string, string> = {
  briefs: "text-fuchsia-600 dark:text-fuchsia-400",
  figures: "text-violet-600 dark:text-violet-400",
  manuscript: "text-blue-600 dark:text-blue-400",
  data: "text-emerald-600 dark:text-emerald-400",
  literature: "text-amber-600 dark:text-amber-400",
  results: "text-cyan-600 dark:text-cyan-400",
  src: "text-indigo-600 dark:text-indigo-400",
  protocol: "text-teal-600 dark:text-teal-400",
  submission: "text-rose-600 dark:text-rose-400",
  notes: "text-sky-600 dark:text-sky-400",
  reviews: "text-orange-600 dark:text-orange-400",
};

export function FolderNodeIcon({
  name,
  expanded,
  className,
}: {
  name: string;
  expanded: boolean;
  className?: string;
}) {
  const tint = FOLDER_TINT[name.toLowerCase()] ?? "text-muted-foreground";
  const Icon = expanded ? FolderOpen : Folder;
  return <Icon className={cn("h-3.5 w-3.5 shrink-0", tint, className)} aria-hidden="true" />;
}

export function FileNodeIcon({
  kind,
  isSymlink,
  className,
}: {
  kind: FileKind;
  isSymlink?: boolean;
  className?: string;
}) {
  let Icon = FileText;
  let tint = "text-muted-foreground";

  switch (kind) {
    case "markdown":
      Icon = FileText;
      tint = "text-sky-600 dark:text-sky-400";
      break;
    case "html":
      Icon = Globe;
      tint = "text-fuchsia-600 dark:text-fuchsia-400";
      break;
    case "latex":
      Icon = FileCode2;
      tint = "text-blue-600 dark:text-blue-400";
      break;
    case "bibtex":
      Icon = FileText;
      tint = "text-amber-600 dark:text-amber-400";
      break;
    case "code":
      Icon = FileCode2;
      tint = "text-indigo-600 dark:text-indigo-400";
      break;
    case "json":
      Icon = Braces;
      tint = "text-yellow-600 dark:text-yellow-400";
      break;
    case "yaml":
      Icon = Settings2;
      tint = "text-slate-600 dark:text-slate-400";
      break;
    case "csv":
      Icon = FileSpreadsheet;
      tint = "text-emerald-600 dark:text-emerald-400";
      break;
    case "image":
      Icon = FileImage;
      tint = "text-violet-600 dark:text-violet-400";
      break;
    case "pdf":
      Icon = FileText;
      tint = "text-rose-600 dark:text-rose-400";
      break;
    case "zip":
      Icon = FileArchive;
      tint = "text-orange-600 dark:text-orange-400";
      break;
    case "binary":
      Icon = Database;
      tint = "text-muted-foreground";
      break;
    default:
      Icon = FileText;
      tint = "text-muted-foreground";
  }

  if (!isSymlink) {
    return <Icon className={cn("h-3.5 w-3.5 shrink-0", tint, className)} aria-hidden="true" />;
  }

  return (
    <span className={cn("relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center", className)}>
      <Icon className={cn("h-3.5 w-3.5", tint)} aria-hidden="true" />
      <Link2
        className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-card text-primary"
        aria-hidden="true"
      />
    </span>
  );
}
