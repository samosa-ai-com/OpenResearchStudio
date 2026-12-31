import { useQuery } from "@tanstack/react-query";
import { Tag } from "@/components/ui/status";
import { studioApi } from "@/features/studio/studioApi";
import { plural } from "@/lib/labels";

interface HostResourcesDTO {
  cpu_cores_logical: number;
  ram_free_gb: number;
  ram_total_gb: number;
  gpus: Array<{ name: string; vram_free_gb: number; vram_total_gb: number }>;
  disks: Array<{ path: string; free_gb: number; total_gb: number }>;
}

const oneDigit = (value: number) => Math.round(value * 10) / 10;

export function Computer() {
  const { data } = useQuery({
    queryKey: ["studio", "host-resources"],
    queryFn: () => studioApi.get<HostResourcesDTO>("/hub/host-resources"),
    retry: 1,
  });

  const facts: string[] = data
    ? [
        plural(data.cpu_cores_logical, "processor"),
        `${oneDigit(data.ram_free_gb)} of ${oneDigit(data.ram_total_gb)} GB memory free`,
        ...data.gpus.map(
          (gpu) => `${gpu.name}, ${oneDigit(gpu.vram_free_gb)} of ${oneDigit(gpu.vram_total_gb)} GB free`
        ),
        ...data.disks.slice(0, 1).map((disk) => `${oneDigit(disk.free_gb)} GB disk space free`),
      ]
    : [];

  return (
    <section aria-label="The studio's computer" className="space-y-3">
      <h2 className="text-sm font-medium">The studio's computer</h2>
      {facts.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {facts.map((fact) => (
            <Tag key={fact}>{fact}</Tag>
          ))}
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        Servers that read files use the files here, not those on an agent's own computer.
      </p>
    </section>
  );
}
