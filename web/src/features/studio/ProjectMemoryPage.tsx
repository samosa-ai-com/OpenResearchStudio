import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Brain, Globe } from "lucide-react";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { MemoryWorkspace } from "./MemoryWorkspace";
import { studioApi, type ProjectSummary } from "./studioApi";

export default function ProjectMemoryPage() {
  const { slug = "" } = useParams<{ slug: string }>();

  const projQ = useQuery({
    queryKey: ["studio", "project", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{ project: ProjectSummary }>(
        `/projects/${encodeURIComponent(slug)}`
      ),
  });

  const project = projQ.data?.project ?? null;
  const projectId = project?.id;
  const projectSlug = project?.slug;
  const projectName = project?.name;
  const projectRef = useMemo(
    () =>
      projectId && projectSlug && projectName
        ? { id: projectId, slug: projectSlug, name: projectName }
        : null,
    [projectId, projectSlug, projectName]
  );

  if (projQ.isPending) {
    return (
      <div className="space-y-4 p-1" aria-busy="true">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-12 w-full" />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      </div>
    );
  }

  if (projQ.isError || !project || !projectRef) {
    return (
      <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-6 text-sm text-destructive">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold">Could not load project memory</p>
            <p className="mt-1 text-xs opacity-90">
              {projQ.error instanceof Error ? projQ.error.message : `Project "${slug}" not found.`}
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void projQ.refetch()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <Brain className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
              Project Memory · Second Brain
            </h1>
            <InfoTooltip
              title="Project vs. General Second Brain"
              content="Memories saved here are stored under this project (`memory/projects/<slug>/`). Toggle `+ General` to also view lab-wide rules shared across every project."
            />
          </div>
          <p className="truncate text-xs text-muted-foreground">
            Durable lessons, cohort caveats, and study summaries for {project.name}
          </p>
        </div>

        <Link
          to="/hub?tab=memory"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Globe className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>All Projects & General</span>
        </Link>
      </div>

      <MemoryWorkspace project={projectRef} />
    </div>
  );
}
