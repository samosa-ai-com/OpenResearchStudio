import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Plus, Search, X } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { STAGE_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { FALLBACK_DOMAIN_PACKS } from "./domainPackDefaults";
import { LiveStatusBanner } from "./LiveStatusBanner";
import { selectClass } from "./pipeline/Field";
import { CreateProject } from "./projects/CreateProject";
import { ChooseFields, ChooseFieldsReminder, GetStarted } from "./projects/GetStarted";
import { ProjectRow } from "./projects/ProjectRow";
import { studioApi, type DomainPackInfo, type ProjectSummary } from "./studioApi";

const DISMISSED_KEY = "ors.get_started.dismissed";

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === "true";
  } catch {
    return false;
  }
}

export default function ProjectsPage() {
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [phase, setPhase] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [dismissed, setDismissed] = useState(readDismissed);

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_KEY, "true");
    } catch {
      /* Private browsing: it comes back next time. */
    }
  };

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });
  const packsQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () =>
      studioApi.get<{ domain_packs: DomainPackInfo[]; enabled_domain_packs?: string[] }>(
        "/domain-packs"
      ),
  });
  const prefsQ = useQuery({
    queryKey: ["studio", "preferences"],
    queryFn: () =>
      studioApi.get<{
        preferences?: { enabled_domain_packs?: string[]; fields_onboarding_completed?: boolean };
      }>("/preferences"),
  });

  const remotePacks = packsQ.data?.domain_packs;
  const packs = remotePacks && remotePacks.length > 0 ? remotePacks : FALLBACK_DOMAIN_PACKS;
  const preferences = prefsQ.data?.preferences;
  const enabledIds =
    preferences?.enabled_domain_packs ??
    packsQ.data?.enabled_domain_packs ??
    packs.filter((pack) => pack.enabled !== false).map((pack) => pack.id);
  const fieldsMissing = preferences?.fields_onboarding_completed === false;

  const fieldName = (id: string) => {
    if (id === "general") return "General";
    const pack = packs.find((candidate) => candidate.id === id);
    return pack ? pack.short_label || pack.label : id.replace(/-/g, " ");
  };

  const projects = useMemo(() => projectsQ.data?.projects ?? [], [projectsQ.data?.projects]);
  const archivedCount = projects.filter((p) => p.workflow_status === "archived").length;
  const listed = showArchived ? projects.length : projects.length - archivedCount;
  const filtering = search.trim() !== "" || phase !== "";
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (!showArchived && p.workflow_status === "archived") return false;
      if (phase && p.current_phase !== phase) return false;
      return !q || `${p.name}\n${p.slug}\n${p.description ?? ""}`.toLowerCase().includes(q);
    });
  }, [projects, search, phase, showArchived]);

  const none = projectsQ.isSuccess && projects.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-80 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Each project is a folder on this computer. Your agents work in it, and you sign off the
            important steps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.createProject()}
            label="Ask Agent to Create"
            testId="ask-agent-create-project"
          />
          <Button
            aria-expanded={creating}
            onClick={() => setCreating((was) => !was)}
            data-testid="new-project-btn"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New project
          </Button>
        </div>
      </div>

      {creating && (
        <CreateProject packs={packs} enabledIds={enabledIds} onClose={() => setCreating(false)} />
      )}

      {fieldsMissing && none && <ChooseFields packs={packs} enabledIds={enabledIds} />}
      {fieldsMissing && projects.length > 0 && !dismissed && (
        <ChooseFieldsReminder onDismiss={dismiss} />
      )}
      {!fieldsMissing && none && !dismissed && <GetStarted onDismiss={dismiss} />}

      {projects.length > 0 && <LiveStatusBanner />}

      {projectsQ.isPending ? (
        <div className="divide-y divide-border border-y border-border" aria-busy="true">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="space-y-2.5 py-5">
              <Skeleton className="h-5 w-64 max-w-full" />
              <Skeleton className="h-4 w-full max-w-xl" />
              <Skeleton className="h-3.5 w-40" />
            </div>
          ))}
        </div>
      ) : projectsQ.isError ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <AlertCircle className="h-8 w-8 text-danger" aria-hidden="true" />
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">Unable to load projects</h2>
            <p className="max-w-md text-xs text-muted-foreground">
              {projectsQ.error instanceof Error
                ? projectsQ.error.message
                : "Check that the studio is running, then try again."}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void projectsQ.refetch()}>
            Retry
          </Button>
        </div>
      ) : none ? (
        !creating && (
          <div className="flex flex-col items-center gap-4 py-14 text-center">
            <div className="space-y-1">
              <h2 className="text-base font-semibold">No projects yet</h2>
              <p className="max-w-md text-sm text-muted-foreground">
                A new project gets its own folder with places for data, analysis, figures and the
                manuscript, and rules that your agents follow.
              </p>
            </div>
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create your first project
            </Button>
          </div>
        )
      ) : (
        <section aria-label="Your projects">
          <div className="flex flex-wrap items-center gap-2.5 pb-3">
            {(listed > 1 || filtering) && (
              <>
                <div className="relative min-w-52 max-w-sm flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search projects..."
                    aria-label="Search projects"
                    className="h-9 pl-8 pr-8 text-xs"
                  />
                  {search && (
                    <button
                      type="button"
                      aria-label="Clear project search"
                      onClick={() => setSearch("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <select
                  aria-label="Filter projects by phase"
                  value={phase}
                  onChange={(e) => setPhase(e.target.value)}
                  className={cn(selectClass, "w-auto")}
                >
                  <option value="">All phases</option>
                  {Object.entries(STAGE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </>
            )}
            {archivedCount > 0 && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                  className="accent-primary"
                />
                Show archived ({archivedCount})
              </label>
            )}
            {filtering && (
              <span role="status" className="ml-auto text-xs tabular-nums text-muted-foreground">
                {visible.length} of {listed} shown
              </span>
            )}
          </div>
          {visible.length > 0 ? (
            <ul className="divide-y divide-border border-y border-border">
              {visible.map((project) => (
                <ProjectRow key={project.id} project={project} fieldName={fieldName} />
              ))}
            </ul>
          ) : (
            <div className="flex flex-col items-center gap-3 border-y border-border py-14 text-center">
              <p className="text-sm text-muted-foreground">
                {filtering ? "No project matches." : "All your projects are archived."}
              </p>
              {filtering && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setPhase("");
                  }}
                >
                  Clear search and filter
                </Button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
