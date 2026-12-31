import {
  Activity,
  BookOpen,
  Cable,
  Compass,
  Database,
  FileCode2,
  FileText,
  FolderGit2,
  FolderInput,
  Inbox,
  ListChecks,
  ScrollText,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Server,
  Wrench,
  type LucideIcon,
} from "lucide-react";

/*
 * The one list of pages. The sidebar, the tabs of a section, the command palette and the browser
 * tab all read from it, so a page has the same name everywhere.
 */

export interface Page {
  path: string;
  label: string;
  Icon: LucideIcon;
  /** Other words people type for it in the command palette. */
  keywords: string;
}

export interface Section {
  label: string;
  Icon: LucideIcon;
  /** The first page is where the sidebar goes. With more than one, they show as tabs. */
  pages: Page[];
}

const single = (page: Page): Section => ({ label: page.label, Icon: page.Icon, pages: [page] });

export const SECTIONS: Section[] = [
  single({
    path: "/",
    label: "Projects",
    Icon: FolderGit2,
    keywords: "home dashboard studies research",
  }),
  single({
    path: "/inbox",
    label: "Inbox",
    Icon: Inbox,
    keywords: "action requests human handoff upload antibot paywall secret approvals waiting",
  }),
  single({
    path: "/data",
    label: "Data",
    Icon: Database,
    keywords: "organizer datasets upload discover phi",
  }),
  single({
    path: "/hub",
    label: "Skills & Memory",
    Icon: Sparkles,
    keywords: "hub second brain lessons",
  }),
  {
    label: "Connections",
    Icon: Cable,
    pages: [
      {
        path: "/snippets",
        label: "Connect Agent",
        Icon: FileCode2,
        keywords: "connections snippet token harness claude codex cursor",
      },
      {
        path: "/clients",
        label: "Access & Roles",
        Icon: ShieldCheck,
        keywords: "connections clients devices rbac permissions",
      },
      {
        path: "/servers",
        label: "Upstream Tools",
        Icon: Server,
        keywords: "connections mcp servers",
      },
      {
        path: "/tools",
        label: "Tools Catalog",
        Icon: Wrench,
        keywords: "connections mcp browser playground search schemas",
      },
      {
        path: "/import",
        label: "Import Config",
        Icon: FolderInput,
        keywords: "connections importer claude desktop json mcp",
      },
    ],
  },
  {
    label: "Settings",
    Icon: Settings,
    pages: [
      {
        path: "/settings",
        label: "Settings",
        Icon: Settings,
        keywords: "preferences presets air defaults",
      },
      {
        path: "/gateway",
        label: "Gateway Status",
        Icon: Activity,
        keywords: "settings health dashboard overview metrics system",
      },
      {
        path: "/logs",
        label: "Logs & Audit",
        Icon: ScrollText,
        keywords: "settings stderr trail live",
      },
      {
        path: "/setup",
        label: "Setup Wizard",
        Icon: Compass,
        keywords: "settings onboarding install fields agent",
      },
    ],
  },
];

export const PROJECT_TABS: ReadonlyArray<{
  segment: string;
  label: string;
  Icon: LucideIcon;
  keywords?: string;
}> = [
  {
    segment: "pipeline",
    label: "Overview",
    Icon: ListChecks,
    keywords: "pipeline gates sign approve plan tasks pivots history settings",
  },
  { segment: "data", label: "Data", Icon: Database },
  { segment: "files", label: "Files & Comments", Icon: FileText },
  { segment: "literature", label: "Literature", Icon: BookOpen },
  { segment: "submission", label: "Submission", Icon: Send },
];

export function findPage(pathname: string): { section?: Section; page?: Page } {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path.startsWith("/projects/")) return { section: SECTIONS[0] };
  for (const section of SECTIONS) {
    const page = section.pages.find((p) => p.path === path);
    if (page) return { section, page };
  }
  return {};
}

export function pageTitle(pathname: string, projectName?: string): string {
  const segment = /^\/projects\/[^/]+\/([^/]+)/.exec(pathname)?.[1];
  const tab = PROJECT_TABS.find((t) => t.segment === segment);
  const parts = tab ? [tab.label, projectName] : [findPage(pathname).page?.label];
  return [...parts, "OpenResearchStudio"].filter(Boolean).join(" · ");
}
