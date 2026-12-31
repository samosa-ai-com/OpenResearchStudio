import { useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Empty, LoadError, SearchBox } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass } from "@/components/ui/status";
import { agentPrompts } from "./agentPrompts";
import { AddData } from "./data/AddData";
import { DatasetDetail } from "./data/DatasetDetail";
import { DatasetRow } from "./data/DatasetRow";
import { FindOpenData } from "./data/FindOpenData";
import type { PilotReport } from "./data/types";
import { studioApi, type DatasetItem, type ProjectSummary } from "./studioApi";

export default function DataOrganizerPage() {
  const { slug } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [pilotReports, setPilotReports] = useState<Record<string, PilotReport>>({});
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const initialDatasetRef = useRef<string | null>(searchParams.get("dataset"));

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const datasetsQ = useQuery({
    queryKey: ["studio", "datasets"],
    queryFn: () => studioApi.get<{ datasets: DatasetItem[] }>("/datasets"),
  });

  const openRequestsQ = useQuery({
    queryKey: ["studio", "human-requests", "open", slug ?? "all"],
    queryFn: () =>
      studioApi.get<{ requests: Array<{ id: string; title: string; kind: string; priority: string }> }>(
        `/human-requests?status=open${slug ? `&project_id=${encodeURIComponent(slug)}` : ""}`
      ),
  });
  const openDatasetReqs = (openRequestsQ.data?.requests ?? []).filter(
    (r) => r.kind === "dataset_download" || r.kind === "file_upload"
  );

  const projects = projectsQ.data?.projects ?? [];
  const allDatasets = datasetsQ.data?.datasets ?? [];
  const activeProj = projects.find((p) => p.slug === slug);
  const baseDatasets = slug
    ? allDatasets.filter((d) => d.projects.some((p) => p.project_id === activeProj?.id))
    : allDatasets;

  const searchText = query.trim().toLowerCase();
  const datasets = searchText
    ? baseDatasets.filter((d) => d.name.toLowerCase().includes(searchText))
    : baseDatasets;

  const selectedId = searchParams.get("dataset");
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set("dataset", id);
    else next.delete("dataset");
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1
            ref={headingRef}
            data-focus="page"
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight focus:outline-none"
          >
            Data
          </h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {slug
              ? "The files this project and its agents work with."
              : "The files your projects and agents work with."}
          </p>
        </div>
        <AgentPromptButton
          prompt={agentPrompts.addDataset(slug)}
          label="Ask your agent to add data"
          testId="ask-agent-add-data"
        />
      </div>

      {openDatasetReqs.length > 0 && (
        <p className="text-sm text-foreground">
          Your agent is waiting for data:{" "}
          <Link
            to={`/inbox?id=${encodeURIComponent(openDatasetReqs[0].id)}`}
            className={factLinkClass}
          >
            {openDatasetReqs[0].title}
          </Link>
          {openDatasetReqs.length > 1 && (
            <>
              {" "}
              and{" "}
              <Link to="/inbox?tab=requests" className={factLinkClass}>
                {openDatasetReqs.length - 1} more
              </Link>
            </>
          )}
        </p>
      )}

      <AddData projectSlug={slug} projects={projects} />

      {datasetsQ.isPending || (slug && projectsQ.isPending) ? (
        <div className="space-y-3" aria-busy="true">
          {Array.from({ length: 3 }).map((_, idx) => (
            <Skeleton key={idx} className="h-12 w-full" />
          ))}
        </div>
      ) : datasetsQ.isError ? (
        <LoadError
          what="the data"
          error={datasetsQ.error}
          onRetry={() => void datasetsQ.refetch()}
        />
      ) : baseDatasets.length === 0 ? (
        <Empty title="No data yet" />
      ) : (
        <div className="space-y-3">
          {baseDatasets.length > 6 && (
            <SearchBox value={query} onChange={setQuery} label="Search data" />
          )}
          {datasets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No data matches your search.</p>
          ) : (
            <ul aria-label="Data" className="divide-y divide-border">
              {datasets.map((dataset) => {
                const open = selectedId === dataset.id;
                return (
                  <DatasetRow
                    key={dataset.id}
                    dataset={dataset}
                    projects={projects}
                    showProjects={!slug}
                    open={open}
                    onToggle={() => setOpen(open ? null : dataset.id)}
                    scrollOnOpen={dataset.id === initialDatasetRef.current}
                  >
                    {open && (
                      <DatasetDetail
                        dataset={dataset}
                        projects={projects}
                        slug={slug}
                        report={pilotReports[dataset.id]}
                        onReport={(report) =>
                          setPilotReports((prev) => ({ ...prev, [dataset.id]: report }))
                        }
                        onRemoved={() => {
                          setOpen(null);
                          headingRef.current?.focus();
                        }}
                      />
                    )}
                  </DatasetRow>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <FindOpenData slug={slug} />
    </div>
  );
}
