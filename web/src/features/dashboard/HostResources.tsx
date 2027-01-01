import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { studioApi } from "@/features/studio/studioApi";

interface HostResourcesDTO {
  studio_hostname?: string;
  scope_notice?: string;
  cpu_cores_logical: number;
  ram_free_gb: number;
  ram_total_gb: number;
  gpus: Array<{ name: string; vram_free_gb: number; vram_total_gb: number }>;
  disks: Array<{ path: string; free_gb: number; total_gb: number }>;
}

/** Live hardware stats for the OpenResearchStudio host machine. */
export function HostResources() {
  const { data, isError, error, refetch } = useQuery({
    queryKey: ["studio", "host-resources"],
    queryFn: () => studioApi.get<HostResourcesDTO>("/hub/host-resources"),
    retry: 1,
  });
  if (isError) {
    return (
      <QueryErrorState
        compact
        title="Could not load Studio host resources"
        error={error}
        onRetry={() => void refetch()}
      />
    );
  }
  if (!data) return null;

  const facts = [
    { label: "Processor", value: `${data.cpu_cores_logical} CPU` },
    { label: "Memory", value: `${data.ram_free_gb} of ${data.ram_total_gb} GB free` },
    ...data.gpus.map((gpu) => ({
      label: "Graphics",
      value: `${gpu.name}, ${gpu.vram_free_gb} of ${gpu.vram_total_gb} GB free`,
    })),
    ...data.disks.slice(0, 1).map((disk) => ({
      label: "Disk",
      value: `${disk.free_gb} GB free`,
      path: disk.path,
    })),
  ] as Array<{ label: string; value: string; path?: string }>;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-1.5 text-base">
          Studio Host Machine
          {data.studio_hostname && (
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground">
              {data.studio_hostname}
            </code>
          )}
          <InfoTooltip
            title="Studio Host Resources & Preflight Budget"
            content={
              data.scope_notice ||
              "Live CPU, RAM, GPU VRAM, and disk stats for the machine hosting OpenResearchStudio. Checked by `studio__check_preflight_budget` before Studio host-side jobs (`studio__run_project_job`, downloads, compilation). Remote agents running local compute use their own machine's hardware."
            }
          />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
          {facts.map(({ label, value, path }, index) => (
            <div key={`${label}-${index}`} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="tabular-nums text-foreground">{value}</dd>
              {path && (
                <dd className="break-all font-mono text-xs text-muted-foreground">{path}</dd>
              )}
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
