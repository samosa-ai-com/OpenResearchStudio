import { Tag } from "@/components/ui/status";
import type { OverviewResponseDTO, SparklineBucketDTO } from "./helpers";
import {
  connectionsText,
  daySummary,
  devicesRolesText,
  serverSummaryText,
} from "./helpers";
import { Sparkline } from "./Sparkline";

export function LastDay({
  kpis,
  buckets,
}: {
  kpis: OverviewResponseDTO["kpis"] | undefined;
  buckets: SparklineBucketDTO[];
}) {
  const summary = daySummary(kpis);
  const serverText = serverSummaryText(kpis);
  const connections = connectionsText(kpis);
  const devicesRoles = devicesRolesText(kpis);
  const facts = [serverText, connections, devicesRoles].filter(
    (fact): fact is string => fact !== null
  );
  const noneRunning =
    serverText !== null && kpis && kpis.upstreams_healthy === 0;

  return (
    <section aria-label="Last 24 hours" className="space-y-3">
      <h2 className="text-sm font-medium">Last 24 hours</h2>
      <p className="text-sm">{summary.text}</p>
      {summary.hasCalls && <Sparkline buckets={buckets} />}
      {facts.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {facts.map((fact) => (
            <Tag key={fact}>{fact}</Tag>
          ))}
        </div>
      )}
      {noneRunning && (
        <p className="text-sm text-muted-foreground">
          They start when an agent needs them.
        </p>
      )}
    </section>
  );
}
