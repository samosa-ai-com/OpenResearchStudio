import { Link } from "react-router-dom";
import { Fold } from "@/components/ui/Fold";
import { factLinkClass } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import {
  roleServersText,
  whoCanUseHint,
  type OverviewMachineDTO,
  type OverviewResponseDTO,
  type OverviewTopologyDTO,
} from "./helpers";

export function WhoCanUse({
  machines,
  topology,
  kpis,
}: {
  machines: OverviewMachineDTO[];
  topology: OverviewTopologyDTO;
  kpis: OverviewResponseDTO["kpis"] | undefined;
}) {
  if (machines.length === 0) return null;

  return (
    <Fold title="Who can use what" hint={whoCanUseHint(kpis, topology)}>
      <div className="space-y-4">
        {machines.map((machine) => {
          const agents = machine.agents ?? [];
          return (
            <div key={machine.id} className="space-y-2">
              <h3 className="text-sm font-medium">{machine.display_name}</h3>
              {agents.length === 0 ? (
                <p className="text-sm text-muted-foreground">No roles</p>
              ) : (
                <ul className="divide-y divide-border">
                  {agents.map((agent) => (
                    <li
                      key={agent.id}
                      className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2"
                    >
                      <span className="text-sm text-foreground">
                        {agent.display_name}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {roleServersText(agent.id, topology)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        <Link to="/clients" className={cn(factLinkClass, "text-sm")}>
          Change it in Access & Roles
        </Link>
      </div>
    </Fold>
  );
}
