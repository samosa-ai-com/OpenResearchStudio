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
  briefs: "text-hue-pink",
  figures: "text-hue-violet",
  manuscript: "text-hue-blue",
  data: "text-hue-teal",
  literature: "text-hue-orange",
  results: "text-hue-teal",
  src: "text-hue-violet",
  protocol: "text-hue-teal",
  submission: "text-hue-pink",
  notes: "text-hue-blue",
  reviews: "text-hue-orange",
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
      tint = "text-hue-blue";
      break;
    case "html":
      Icon = Globe;
      tint = "text-hue-pink";
      break;
    case "latex":
      Icon = FileCode2;
      tint = "text-hue-blue";
      break;
    case "bibtex":
      Icon = FileText;
      tint = "text-hue-orange";
      break;
    case "code":
      Icon = FileCode2;
      tint = "text-hue-violet";
      break;
    case "json":
      Icon = Braces;
      tint = "text-hue-orange";
      break;
    case "yaml":
      Icon = Settings2;
      tint = "text-muted-foreground";
      break;
    case "csv":
      Icon = FileSpreadsheet;
      tint = "text-hue-teal";
      break;
    case "image":
      Icon = FileImage;
      tint = "text-hue-violet";
      break;
    case "pdf":
      Icon = FileText;
      tint = "text-hue-pink";
      break;
    case "zip":
      Icon = FileArchive;
      tint = "text-hue-orange";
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
