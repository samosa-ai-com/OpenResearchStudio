import { useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiClientError, api } from "@/lib/api";
import { useSseEvent } from "@/lib/sse";
import { Attention } from "./Attention";
import { Computer } from "./Computer";
import { LastDay } from "./LastDay";
import { RecentCalls } from "./RecentCalls";
import { WhoCanUse } from "./WhoCanUse";
import { buildAttentionRows, type OverviewResponseDTO } from "./helpers";

export function DashboardPage() {
  const queryClient = useQueryClient();

  const overviewQuery = useQuery({
    queryKey: ["overview"],
    queryFn: () => api.get<OverviewResponseDTO>("/api/v1/overview"),
    refetchInterval: 30_000,
    retry: (failureCount, err) => {
      if (err instanceof ApiClientError && err.isUnauthenticated) {
        return false;
      }
      return failureCount < 1;
    },
  });

  useEffect(() => {
    if (
      overviewQuery.error instanceof ApiClientError &&
      overviewQuery.error.isUnauthenticated
    ) {
      window.dispatchEvent(new CustomEvent("ors:unauthenticated"));
    }
  }, [overviewQuery.error]);

  const invalidateOverview = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["overview"] });
  }, [queryClient]);

  useSseEvent("server.health", invalidateOverview);
  useSseEvent("client.connected", invalidateOverview);
  useSseEvent("policy.changed", invalidateOverview);

  const heading = (
    <h1
      data-focus="page"
      tabIndex={-1}
      className="text-2xl font-semibold tracking-tight focus:outline-none"
    >
      Gateway Status
    </h1>
  );

  if (overviewQuery.isPending) {
    return (
      <div className="max-w-4xl space-y-6">
        {heading}
        <div
          className="space-y-3"
          aria-busy="true"
          aria-label="Loading the status"
        >
          <Skeleton className="h-4 w-72 max-w-full" />
          <Skeleton className="h-4 w-64 max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
      </div>
    );
  }

  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <div className="max-w-4xl space-y-6">
        {heading}
        <LoadError
          what="the status"
          error={overviewQuery.error}
          onRetry={() => void overviewQuery.refetch()}
        />
      </div>
    );
  }

  const data = overviewQuery.data;
  const topology = data.topology ?? { machines: [], servers: [], edges: [] };
  const attentionRows = buildAttentionRows(data.attention_queue ?? [], topology);

  return (
    <div className="max-w-4xl space-y-8">
      {heading}
      <Attention rows={attentionRows} />
      <LastDay kpis={data.kpis} buckets={data.sparkline_24h ?? []} />
      <RecentCalls
        initialCalls={data.recent_calls ?? []}
        topology={topology}
      />
      <WhoCanUse
        machines={topology.machines ?? []}
        topology={topology}
        kpis={data.kpis}
      />
      <Computer />
    </div>
  );
}

export default DashboardPage;
