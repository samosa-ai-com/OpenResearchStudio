import {
  AlertTriangle,
  Database,
  FileText,
  FileUp,
  GitBranch,
  KeyRound,
  ListChecks,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { StatusTone } from "@/components/ui/status";
import { describePivotImpact, humanizeGate, humanizeGateStatus, plural } from "@/lib/labels";
import type { InboxResponse } from "./types";

/** The values of ?tab= that narrow the list. Other pages link to them. */
export const INBOX_KINDS = ["requests", "gates", "pivots", "tasks", "media", "alerts"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

type Row<K extends keyof InboxResponse> = NonNullable<InboxResponse[K]> extends Array<infer T>
  ? T
  : never;

export type InboxSource =
  | { type: "request"; request: Row<"requests"> }
  | { type: "gate"; gate: Row<"pending_gates"> }
  | { type: "pivot"; pivot: Row<"open_pivots"> }
  | { type: "task"; task: Row<"open_human_tasks"> }
  | { type: "papers"; papers: Row<"open_paywall_items">[] }
  | { type: "template"; template: Row<"open_template_items"> }
  | { type: "comment"; comment: Row<"blocker_comments"> }
  | { type: "phi"; dataset: Row<"unreviewed_phi_datasets"> }
  | { type: "batch"; batch: Row<"failed_batches"> }
  | { type: "drift"; drift: Row<"phase_drift_items"> };

export interface InboxItem {
  /** Used as ?id=. A request keeps its own id, because agents hand out links to it. */
  id: string;
  kind: InboxKind;
  /** Work has stopped until this is dealt with. */
  blocking: boolean;
  /** How many things this one row stands for. */
  count: number;
  title: string;
  label: string;
  Icon: LucideIcon;
  status?: { tone: StatusTone; text: string };
  project?: { name: string; to: string };
  createdAt?: string;
  /** The agent or person who asked. */
  askedBy?: string;
  source: InboxSource;
}

const REQUEST_KINDS: Record<string, { label: string; Icon: LucideIcon; projectPage: string }> = {
  dataset_download: { label: "Data to download", Icon: Database, projectPage: "data" },
  paper_or_pdf: { label: "PDF needed", Icon: FileText, projectPage: "literature" },
  file_upload: { label: "File needed", Icon: FileUp, projectPage: "files" },
  credential_or_secret: { label: "Key or password", Icon: KeyRound, projectPage: "files" },
  decision_or_input: { label: "Question", Icon: MessageSquare, projectPage: "files" },
  manual_action: { label: "Something to do", Icon: Wrench, projectPage: "files" },
  gate_autonomy_grant: { label: "Permission to pass gates", Icon: Sparkles, projectPage: "pipeline" },
};

const TASK_LABELS: Record<string, string> = {
  human: "Your task",
  joint: "Shared task",
};
const AGENT_TASK_LABEL = "Agent's task";

export function projectPath(slug: string, page: string) {
  return `/projects/${encodeURIComponent(slug)}/${page}`;
}

function projectLink(
  row: { project_slug: string | null; project_name: string | null },
  page: string
): InboxItem["project"] {
  if (!row.project_slug) return undefined;
  return { name: row.project_name || row.project_slug, to: projectPath(row.project_slug, page) };
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Everything that waits for a person, as one list: what holds up work first, then the rest. */
export function buildInboxItems(data: InboxResponse): InboxItem[] {
  const items: InboxItem[] = [];

  for (const request of data.requests) {
    if (request.status !== "open") continue;
    const kind = REQUEST_KINDS[request.kind] ?? REQUEST_KINDS.manual_action;
    items.push({
      id: request.id,
      kind: "requests",
      blocking: request.priority === "blocking",
      count: 1,
      title: request.title,
      label: kind.label,
      Icon: kind.Icon,
      status:
        request.priority === "blocking"
          ? { tone: "danger", text: "Holding up work" }
          : request.priority === "high"
            ? { tone: "warning", text: "High priority" }
            : undefined,
      project: projectLink(request, kind.projectPage),
      createdAt: request.created_at,
      askedBy: request.requested_by,
      source: { type: "request", request },
    });
  }

  for (const gate of data.pending_gates) {
    const status = gate.status ?? "pending";
    items.push({
      id: `gate:${gate.project_slug}:${gate.gate_key}`,
      kind: "gates",
      // After "revision requested" or "rejected" the next move is the agent's.
      blocking: status === "pending",
      count: 1,
      title: humanizeGate(gate.gate_key),
      label: "Gate",
      Icon: ShieldCheck,
      status: { tone: "warning", text: humanizeGateStatus(status) },
      project: projectLink(gate, "pipeline"),
      source: { type: "gate", gate },
    });
  }

  for (const dataset of data.unreviewed_phi_datasets ?? []) {
    items.push({
      id: `phi:${dataset.project_slug ?? "global"}:${dataset.id}`,
      kind: "alerts",
      blocking: true,
      count: 1,
      title: dataset.name,
      label: "Possible patient data",
      Icon: AlertTriangle,
      status: { tone: "danger", text: "Not reviewed" },
      project: projectLink(dataset, "data"),
      source: { type: "phi", dataset },
    });
  }

  for (const task of data.open_human_tasks ?? []) {
    const blocked = task.status === "blocked";
    items.push({
      id: `task:${task.id}`,
      kind: "tasks",
      blocking: blocked,
      count: 1,
      title: task.title,
      label: TASK_LABELS[task.owner] ?? AGENT_TASK_LABEL,
      Icon: ListChecks,
      status: blocked ? { tone: "danger", text: "Blocked" } : undefined,
      project: projectLink(task, "pipeline"),
      source: { type: "task", task },
    });
  }

  for (const comment of data.blocker_comments ?? []) {
    const blocker = comment.severity.toLowerCase() === "blocker";
    items.push({
      id: `comment:${comment.id}`,
      kind: "alerts",
      blocking: blocker,
      count: 1,
      title: comment.body,
      label: "Comment",
      Icon: MessageSquare,
      status: { tone: blocker ? "danger" : "warning", text: capitalize(comment.severity) },
      project: projectLink(comment, "files"),
      source: { type: "comment", comment },
    });
  }

  for (const pivot of data.open_pivots ?? []) {
    items.push({
      id: `pivot:${pivot.id}`,
      kind: "pivots",
      blocking: false,
      count: 1,
      title: pivot.title,
      label: "Change to the study",
      Icon: GitBranch,
      status: describePivotImpact(pivot.impact_class),
      project: projectLink(pivot, "pipeline"),
      createdAt: pivot.created_at,
      source: { type: "pivot", pivot },
    });
  }

  for (const drift of data.phase_drift_items ?? []) {
    items.push({
      id: `drift:${drift.project_id}`,
      kind: "alerts",
      blocking: false,
      count: 1,
      title: "The files are further along than the project",
      label: "Out of step",
      Icon: AlertTriangle,
      project: projectLink(drift, "pipeline"),
      source: { type: "drift", drift },
    });
  }

  for (const batch of data.failed_batches ?? []) {
    items.push({
      id: `batch:${batch.id}`,
      kind: "alerts",
      blocking: false,
      count: 1,
      title: `${batch.batch_label}: ${plural(batch.anomalies.length, "anomaly", "anomalies")}`,
      label: "Collected data",
      Icon: AlertTriangle,
      project: projectLink(batch, "data"),
      source: { type: "batch", batch },
    });
  }

  // Papers are fetched together, so each project gets one row for all of them.
  const papersByProject = new Map<string, InboxResponse["open_paywall_items"]>();
  for (const paper of data.open_paywall_items) {
    const papers = papersByProject.get(paper.project_slug);
    if (papers) papers.push(paper);
    else papersByProject.set(paper.project_slug, [paper]);
  }
  for (const [slug, papers] of papersByProject) {
    items.push({
      id: `papers:${slug}`,
      kind: "media",
      blocking: false,
      count: papers.length,
      title: papers.length === 1 ? papers[0].title : `${papers.length} paywalled papers need a PDF`,
      label: papers.length === 1 ? "Paywalled paper" : "Paywalled papers",
      Icon: FileText,
      project: projectLink(papers[0], "literature"),
      source: { type: "papers", papers },
    });
  }

  for (const template of data.open_template_items) {
    items.push({
      id: `template:${template.id}`,
      kind: "media",
      blocking: false,
      count: 1,
      title: template.journal_name,
      label: "Journal template",
      Icon: FileText,
      project: projectLink(template, "submission"),
      source: { type: "template", template },
    });
  }

  return [...items.filter((item) => item.blocking), ...items.filter((item) => !item.blocking)];
}

/** How many things wait, per kind. The server's totals win: it sends at most 50 papers. */
export function countByKind(data: InboxResponse, items: InboxItem[]): Record<InboxKind | "all", number> {
  const count = (kind: InboxKind) =>
    items.reduce((sum, item) => (item.kind === kind ? sum + item.count : sum), 0);
  const counts = {
    requests: count("requests"),
    gates: count("gates"),
    pivots: count("pivots"),
    tasks: count("tasks"),
    media:
      (data.counts.open_paywall ?? data.open_paywall_items.length) +
      (data.counts.open_templates ?? data.open_template_items.length),
    alerts: count("alerts"),
  };
  const sum = Object.values(counts).reduce((a, b) => a + b, 0);
  return { ...counts, all: data.total_actionable ?? data.counts.total_actionable ?? sum };
}
