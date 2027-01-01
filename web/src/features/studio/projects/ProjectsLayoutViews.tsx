import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Archive,
  ArchiveRestore,
  MessageSquare,
  Pencil,
  Pin,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { humanizeAutonomyMode, humanizeGate, humanizeStage, plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { ProjectSummary } from "../studioApi";
import {
  formatRelativeTime,
  getLifecycleIndex,
  getOpenActionsCount,
  LIFECYCLE_BUCKETS,
  MACRO_BOARD_COLUMNS,
  QUICK_ACTIONS,
  TIER_DESCRIPTIONS,
} from "./projectHelpers";

export interface SharedLayoutProps {
  projects: ProjectSummary[];
  packShortLabel: Map<string, string>;
  hasRail?: boolean;
  onTogglePin: (project: ProjectSummary) => void;
  onToggleArchive: (project: ProjectSummary) => void;
  onUpdateProject: (slug: string, payload: { name: string; description: string }) => void;
  onDeleteProject: (slug: string, deleteFiles: boolean) => void;
  isUpdating: boolean;
  isDeleting: boolean;
  isPinning: boolean;
}

function MiniProgressBar({ project }: { project: ProjectSummary }) {
  const activeIdx = getLifecycleIndex(project.current_phase);
  const pct = Math.round(((activeIdx + 1) / LIFECYCLE_BUCKETS.length) * 100);
  return (
    <div
      className="flex items-center gap-1.5"
      title={`${humanizeStage(project.current_phase)} (${activeIdx + 1}/${LIFECYCLE_BUCKETS.length})`}
    >
      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-all",
            project.phase_drift?.out_of_sync && !project.phase_drift.acknowledged
              ? "bg-warning-fill"
              : activeIdx === LIFECYCLE_BUCKETS.length - 1
                ? "bg-success-fill"
                : "bg-primary"
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/** 2. Compact Density Table — built for 50–200+ projects inside one viewport. */
export function CompactTableView({
  projects,
  packShortLabel,
  onTogglePin,
  onToggleArchive,
  isPinning,
  isUpdating,
}: SharedLayoutProps) {
  return (
    <div
      data-testid="projects-layout-table"
      className="overflow-x-auto rounded-lg border border-border bg-card"
    >
      <table className="w-full min-w-[780px] border-collapse text-left text-xs">
        <thead className="border-b border-border bg-muted/45 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <tr>
            <th className="w-9 px-2 py-2 text-center">Pin</th>
            <th className="px-3 py-2">Project</th>
            <th className="px-3 py-2">Phase</th>
            <th className="px-3 py-2">Actions</th>
            <th className="px-3 py-2">Data Tier</th>
            <th className="px-3 py-2 text-right">Updated</th>
            <th className="px-3 py-2 text-right">Open</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/70">
          {projects.map((p) => {
            const isArchived = p.workflow_status === "archived";
            const actions = getOpenActionsCount(p);
            return (
              <tr
                key={p.id}
                className={cn(
                  "transition-colors hover:bg-muted/35",
                  p.pinned && "bg-primary/[0.03]",
                  isArchived && "opacity-75"
                )}
              >
                <td className="px-2 py-1.5 text-center">
                  <button
                    type="button"
                    aria-label={p.pinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                    aria-pressed={Boolean(p.pinned)}
                    disabled={isPinning}
                    onClick={() => onTogglePin(p)}
                    className={cn(
                      "rounded p-1 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      p.pinned ? "text-primary" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Pin className={cn("h-3.5 w-3.5", p.pinned && "fill-primary/25")} />
                  </button>
                </td>
                <td className="max-w-[300px] px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/projects/${encodeURIComponent(p.slug)}/files`}
                      className="truncate font-semibold text-foreground hover:text-primary hover:underline"
                    >
                      {p.name}
                    </Link>
                    <Tag className="hidden shrink-0 text-[10px] sm:inline-flex">
                      {packShortLabel.get(p.domain_pack) ?? p.domain_pack.replace(/-/g, " ")}
                    </Tag>
                    {isArchived && <Tag className="shrink-0 text-[10px]">archived</Tag>}
                  </div>
                  <div className="truncate font-mono text-[10px] text-muted-foreground">
                    {p.slug}
                  </div>
                </td>
                <td className="px-3 py-1.5 whitespace-nowrap">
                  <div className="flex items-center gap-2">
                    <MiniProgressBar project={p} />
                    <span className="font-medium text-foreground">
                      {humanizeStage(p.current_phase)}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-1.5 whitespace-nowrap tabular-nums">
                  {actions > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning-fill/15 px-2 py-0.5 font-medium text-warning">
                      {p.pending_gate ? humanizeGate(p.pending_gate, true) : `${actions} open`}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3 py-1.5 whitespace-nowrap">
                  {p.data_tiers.length > 0 ? (
                    <div className="flex gap-1">
                      {p.data_tiers.map((t) => (
                        <Tag key={t} className="text-[10px]">
                          {t}
                        </Tag>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatRelativeTime(p.updated_at)}
                </td>
                <td className="px-3 py-1.5 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    {QUICK_ACTIONS.slice(0, 3).map(({ key, label, title, Icon }) => (
                      <Link
                        key={key}
                        to={`/projects/${encodeURIComponent(p.slug)}/${key}`}
                        title={title}
                        aria-label={`${label} for ${p.name}`}
                        className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                      >
                        <Icon className="h-3 w-3" />
                      </Link>
                    ))}
                    <button
                      type="button"
                      aria-label={isArchived ? `Restore ${p.name}` : `Archive ${p.name}`}
                      title={isArchived ? "Restore project" : "Archive project"}
                      disabled={isUpdating}
                      onClick={() => onToggleArchive(p)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {isArchived ? (
                        <ArchiveRestore className="h-3 w-3" />
                      ) : (
                        <Archive className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 3. Split Master-Detail Workbench — scrollable list left + live Command Deck right. */
export function SplitWorkbenchView({
  projects,
  packShortLabel,
  onTogglePin,
  onToggleArchive,
  onUpdateProject,
  onDeleteProject,
  isUpdating,
  isDeleting,
  isPinning,
}: SharedLayoutProps) {
  const [selectedId, setSelectedId] = useState<string>(() => projects[0]?.id ?? "");
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteFilesToo, setDeleteFilesToo] = useState(false);

  const selected = projects.find((p) => p.id === selectedId) ?? projects[0] ?? null;

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
    }
  }, [selected, selectedId]);

  useEffect(() => {
    setEditing(false);
    setConfirmDelete(false);
    setDeleteFilesToo(false);
  }, [selected?.id]);

  if (!selected) return null;

  const activeStageIdx = getLifecycleIndex(selected.current_phase);
  const detectedStageIdx = selected.phase_drift?.out_of_sync
    ? Math.max(activeStageIdx, getLifecycleIndex(selected.phase_drift.detected_stage))
    : activeStageIdx;
  const isArchived = selected.workflow_status === "archived";

  return (
    <div
      data-testid="projects-layout-split"
      className="grid grid-cols-1 gap-4 lg:h-[calc(100vh-17.5rem)] lg:min-h-[460px] lg:grid-cols-[340px_minmax(0,1fr)]"
    >
      {/* Left: Scrollable Master List */}
      <div className="ors-scroll flex min-h-0 flex-col divide-y divide-border/70 overflow-y-auto rounded-lg border border-border bg-card">
        {projects.map((p) => {
          const isActive = p.id === selected.id;
          const actions = getOpenActionsCount(p);
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => setSelectedId(p.id)}
              className={cn(
                "flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                isActive ? "bg-accent/80 text-accent-foreground" : "hover:bg-muted/40"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {p.pinned && (
                    <Pin className="h-3 w-3 shrink-0 fill-primary/25 text-primary" aria-hidden="true" />
                  )}
                  <span className="truncate text-xs font-semibold">{p.name}</span>
                </div>
                <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                  {formatRelativeTime(p.updated_at)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="truncate">{humanizeStage(p.current_phase)}</span>
                {actions > 0 && (
                  <span className="shrink-0 rounded-full bg-warning-fill/20 px-1.5 font-semibold text-warning tabular-nums">
                    {actions}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Right: Live Project Command Deck */}
      <div className="ors-scroll flex min-h-0 flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight">
                <Link
                  to={`/projects/${encodeURIComponent(selected.slug)}/files`}
                  className="hover:text-primary hover:underline"
                >
                  {selected.name}
                </Link>
              </h2>
              <Tag className="font-medium text-foreground">
                {humanizeStage(selected.current_phase)}
              </Tag>
              {isArchived && <Tag>archived</Tag>}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono">{selected.slug}</span>
              <span>·</span>
              <Tag>
                {packShortLabel.get(selected.domain_pack) ??
                  selected.domain_pack.replace(/-/g, " ")}
              </Tag>
              <span>·</span>
              <span className="tabular-nums">Updated {formatRelativeTime(selected.updated_at)}</span>
              {(selected.papers_count ?? 0) > 0 && (
                <>
                  <span>·</span>
                  <span className="tabular-nums">{plural(selected.papers_count ?? 0, "paper")}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label={selected.pinned ? `Unpin ${selected.name}` : `Pin ${selected.name}`}
              aria-pressed={Boolean(selected.pinned)}
              disabled={isPinning}
              onClick={() => onTogglePin(selected)}
              className={cn(
                "rounded border border-border p-1.5 transition-colors hover:bg-muted",
                selected.pinned ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground"
              )}
            >
              <Pin className={cn("h-3.5 w-3.5", selected.pinned && "fill-primary/25")} />
            </button>
            <button
              type="button"
              aria-label={`Edit ${selected.name}`}
              onClick={() => {
                setConfirmDelete(false);
                if (editing) {
                  setEditing(false);
                } else {
                  setEditName(selected.name);
                  setEditDesc(selected.description ?? "");
                  setEditing(true);
                }
              }}
              className="rounded border border-border p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={isArchived ? `Restore ${selected.name}` : `Archive ${selected.name}`}
              disabled={isUpdating}
              onClick={() => onToggleArchive(selected)}
              className="rounded border border-border p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {isArchived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              aria-label={`Delete ${selected.name}`}
              onClick={() => {
                setEditing(false);
                setDeleteFilesToo(false);
                setConfirmDelete((v) => !v);
              }}
              className="rounded border border-border p-1.5 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {editing && (
          <form
            className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!editName.trim()) return;
              onUpdateProject(selected.slug, { name: editName.trim(), description: editDesc.trim() });
              setEditing(false);
            }}
          >
            <Input
              aria-label="Project name"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Project name"
              className="h-8 text-xs"
            />
            <Input
              aria-label="Short description"
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              placeholder="Short description..."
              className="h-8 text-xs"
            />
            <div className="flex justify-end gap-1.5">
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" className="h-7 text-xs" disabled={!editName.trim() || isUpdating}>
                Save
              </Button>
            </div>
          </form>
        )}

        {confirmDelete && (
          <div className="space-y-2.5 rounded-lg border border-danger-fill/40 bg-danger-fill/5 p-3 text-xs">
            <p className="font-medium">Remove {selected.name} from the registry?</p>
            <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
              <input
                type="checkbox"
                checked={deleteFilesToo}
                onChange={(e) => setDeleteFilesToo(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-danger"
              />
              <span>Also permanently delete workspace folder on disk</span>
            </label>
            <div className="flex justify-end gap-1.5">
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-7 text-xs"
                disabled={isDeleting}
                onClick={() => {
                  onDeleteProject(selected.slug, deleteFilesToo);
                  setConfirmDelete(false);
                }}
              >
                {isDeleting ? "Removing..." : "Confirm Delete"}
              </Button>
            </div>
          </div>
        )}

        {selected.description && (
          <p className="max-w-[70ch] text-sm leading-relaxed text-muted-foreground">
            {selected.description}
          </p>
        )}

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Lifecycle Progress
          </div>
          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
            {LIFECYCLE_BUCKETS.map((stage, idx) => {
              const done = idx < activeStageIdx;
              const current = idx === activeStageIdx;
              const driftAhead =
                Boolean(selected.phase_drift?.out_of_sync) &&
                idx > activeStageIdx &&
                idx <= detectedStageIdx;
              return (
                <div key={stage.label} className="space-y-1">
                  <div
                    className={cn(
                      "h-2 rounded-full",
                      done
                        ? "bg-success-fill/80"
                        : current
                          ? "bg-primary"
                          : driftAhead
                            ? "bg-warning-fill/70"
                            : "bg-muted"
                    )}
                  />
                  <div
                    className={cn(
                      "truncate text-center text-[11px]",
                      current
                        ? "font-semibold text-primary"
                        : done
                          ? "text-success"
                          : driftAhead
                            ? "text-warning"
                            : "text-muted-foreground"
                    )}
                  >
                    {stage.label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {selected.autonomy_mode && selected.autonomy_mode !== "supervised" && (
            <Tag>{humanizeAutonomyMode(selected.autonomy_mode)}</Tag>
          )}
          {selected.pending_gate && (
            <Link
              to={`/projects/${encodeURIComponent(selected.slug)}/pipeline?gate=${encodeURIComponent(selected.pending_gate)}`}
              className={cn(factLinkClass, "text-warning")}
            >
              <Status tone="warning">{humanizeGate(selected.pending_gate, true)} needs your review</Status>
            </Link>
          )}
          {selected.phase_drift?.out_of_sync && !selected.phase_drift.acknowledged && (
            <Link
              to={`/projects/${encodeURIComponent(selected.slug)}/pipeline`}
              className={cn(factLinkClass, "text-warning")}
            >
              <Status tone="warning">
                {selected.phase_drift.bypassed_gates.length > 0 ? "Gates bypassed" : "Phase behind work"}
              </Status>
            </Link>
          )}
          {selected.open_comments_count > 0 && (
            <Link to={`/projects/${encodeURIComponent(selected.slug)}/files`}>
              <Tag className="tabular-nums">
                <MessageSquare className="h-3 w-3" />
                {plural(selected.open_comments_count, "open comment")}
              </Tag>
            </Link>
          )}
          {selected.data_tiers.map((tier) => (
            <span key={tier} className="inline-flex items-center gap-1">
              <Tag>{tier} data</Tag>
              <InfoTooltip
                title={`Data Tier: ${tier}`}
                content={TIER_DESCRIPTIONS[tier] ?? "Controls AI access to project datasets."}
              />
            </span>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {[
            ["Human Tasks", selected.pending_human_tasks],
            ["Joint Tasks", selected.pending_joint_tasks ?? 0],
            ["AI Tasks", selected.pending_ai_tasks],
            ["Blocked", selected.blocked_tasks_count ?? 0],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-md border border-border bg-muted/25 px-3 py-2">
              <div className="text-[11px] text-muted-foreground">{label}</div>
              <div className="text-base font-semibold tabular-nums">{value}</div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {QUICK_ACTIONS.map(({ key, label, title, Icon }) => (
            <Link
              key={key}
              to={`/projects/${encodeURIComponent(selected.slug)}/${key}`}
              title={title}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-accent-foreground"
            >
              <Icon className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{label}</span>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 4. Phase Board (5 Macro Swimlanes) — scans 25–30 studies across stages. */
export function PhaseBoardView({
  projects,
  packShortLabel,
  onTogglePin,
  isPinning,
}: SharedLayoutProps) {
  return (
    <div
      data-testid="projects-layout-board"
      className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5"
    >
      {MACRO_BOARD_COLUMNS.map((col) => {
        const colItems = projects.filter((p) =>
          (col.phases as readonly string[]).includes(p.current_phase)
        );
        return (
          <section
            key={col.id}
            aria-label={col.label}
            className="flex min-h-[200px] flex-col rounded-lg border border-border bg-muted/20"
          >
            <header className="flex items-center justify-between border-b border-border/80 px-3 py-2">
              <h3 className="truncate text-xs font-semibold text-foreground">{col.label}</h3>
              <span className="rounded-full bg-background px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground tabular-nums">
                {colItems.length}
              </span>
            </header>
            <div className="ors-scroll flex flex-col gap-2 overflow-y-auto p-2 lg:max-h-[calc(100vh-19.5rem)] lg:min-h-[300px]">
              {colItems.length === 0 ? (
                <div className="px-2 py-6 text-center text-[11px] text-muted-foreground">
                  No projects
                </div>
              ) : (
                colItems.map((p) => {
                  const actions = getOpenActionsCount(p);
                  return (
                    <div
                      key={p.id}
                      className={cn(
                        "rounded-md border border-border bg-card p-2.5 text-xs transition-colors hover:border-primary/45",
                        p.pinned && "border-primary/40 bg-primary/[0.02]"
                      )}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <Link
                          to={`/projects/${encodeURIComponent(p.slug)}/files`}
                          className="line-clamp-2 font-semibold leading-snug text-foreground hover:text-primary hover:underline"
                        >
                          {p.name}
                        </Link>
                        <button
                          type="button"
                          aria-label={p.pinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                          aria-pressed={Boolean(p.pinned)}
                          disabled={isPinning}
                          onClick={() => onTogglePin(p)}
                          className={cn(
                            "shrink-0 rounded p-0.5 hover:bg-muted",
                            p.pinned ? "text-primary" : "text-muted-foreground"
                          )}
                        >
                          <Pin className={cn("h-3 w-3", p.pinned && "fill-primary/25")} />
                        </button>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                        <Tag className="text-[10px]">
                          {packShortLabel.get(p.domain_pack) ?? p.domain_pack.replace(/-/g, " ")}
                        </Tag>
                        {actions > 0 && (
                          <span className="rounded-full bg-warning-fill/20 px-1.5 font-semibold text-warning tabular-nums">
                            {actions}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
                        <span className="tabular-nums">{formatRelativeTime(p.updated_at)}</span>
                        <div className="flex items-center gap-1">
                          <Link
                            to={`/projects/${encodeURIComponent(p.slug)}/files`}
                            title="Files"
                            aria-label={`Files for ${p.name}`}
                            className="rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
                          >
                            Files
                          </Link>
                          <Link
                            to={`/projects/${encodeURIComponent(p.slug)}/pipeline`}
                            title="Pipeline"
                            aria-label={`Pipeline and gates for ${p.name}`}
                            className="rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
                          >
                            Gates
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** 5. Compact Focus Grid — tight 3–4 col tile grid showing 9–12 studies above the fold. */
export function FocusGridView({
  projects,
  packShortLabel,
  hasRail = false,
  onTogglePin,
  isPinning,
}: SharedLayoutProps) {
  return (
    <div
      data-testid="projects-layout-grid"
      className={cn(
        "grid grid-cols-1 gap-3 sm:grid-cols-2",
        hasRail ? "lg:grid-cols-2 2xl:grid-cols-4" : "lg:grid-cols-3 xl:grid-cols-4"
      )}
    >
      {projects.map((p) => {
        const actions = getOpenActionsCount(p);
        return (
          <div
            key={p.id}
            className={cn(
              "flex flex-col justify-between gap-2.5 rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/45",
              p.pinned && "border-primary/45 bg-primary/[0.025]",
              p.workflow_status === "archived" && "opacity-75"
            )}
          >
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <Link
                  to={`/projects/${encodeURIComponent(p.slug)}/files`}
                  className="line-clamp-1 text-sm font-semibold text-foreground hover:text-primary hover:underline"
                >
                  {p.name}
                </Link>
                <button
                  type="button"
                  aria-label={p.pinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                  aria-pressed={Boolean(p.pinned)}
                  disabled={isPinning}
                  onClick={() => onTogglePin(p)}
                  className={cn(
                    "shrink-0 rounded p-0.5 hover:bg-muted",
                    p.pinned ? "text-primary" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Pin className={cn("h-3.5 w-3.5", p.pinned && "fill-primary/25")} />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <Tag className="text-[10px] font-medium text-foreground">
                  {humanizeStage(p.current_phase)}
                </Tag>
                <Tag className="text-[10px]">
                  {packShortLabel.get(p.domain_pack) ?? p.domain_pack.replace(/-/g, " ")}
                </Tag>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <MiniProgressBar project={p} />
              {actions > 0 && (
                <span className="rounded-full bg-warning-fill/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning tabular-nums">
                  {actions} open
                </span>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border/60 pt-2">
              <span className="text-[10px] text-muted-foreground tabular-nums">
                {formatRelativeTime(p.updated_at)}
              </span>
              <div className="flex items-center gap-1">
                {QUICK_ACTIONS.map(({ key, label, title, Icon }) => (
                  <Link
                    key={key}
                    to={`/projects/${encodeURIComponent(p.slug)}/${key}`}
                    title={title}
                    aria-label={`${label} for ${p.name}`}
                    className="inline-flex h-6 w-6 items-center justify-center rounded border border-border/80 bg-muted/35 text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground"
                  >
                    <Icon className="h-3 w-3" />
                  </Link>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
