import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Calls } from "./Calls";
import { LiveOutput } from "./LiveOutput";
import { Problems } from "./Problems";
import type { UpstreamServerListResponse } from "./utils";

export default function LogsPage() {
  const serversQuery = useQuery({
    queryKey: ["servers"],
    queryFn: () => api.get<UpstreamServerListResponse>("/api/v1/servers"),
    staleTime: 30_000,
  });

  const servers = serversQuery.data?.items ?? [];

  return (
    <div className="max-w-5xl space-y-10">
      <h1
        data-focus="page"
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight focus:outline-none"
      >
        Logs &amp; Audit
      </h1>
      <Problems />
      <Calls servers={servers} />
      <LiveOutput />
    </div>
  );
}
