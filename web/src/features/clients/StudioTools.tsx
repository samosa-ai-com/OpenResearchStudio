import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Fold } from "@/components/ui/Fold";
import { LoadError, SearchBox } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { studioApi } from "@/features/studio/studioApi";

interface RoleTool {
  name: string;
  full_name: string;
  description: string;
  roles: Record<string, boolean>;
}

interface RoleToolsResponse {
  roles: string[];
  groups: { project_research?: RoleTool[]; system_config?: RoleTool[] };
}

/** "advance_phase" to "Advance phase" */
function toolTitle(name: string): string {
  const words = name.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function ToolRows({ title, tools }: { title: string; tools: RoleTool[] }) {
  if (tools.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-1">
      <h4 className="text-xs font-semibold text-muted-foreground">
        {title} <span className="font-normal tabular-nums">{tools.length}</span>
      </h4>
      <ul className="divide-y divide-border border-y border-border">
        {tools.map((tool) => (
          <li
            key={tool.full_name}
            title={tool.full_name}
            className="grid gap-x-4 py-2 md:grid-cols-[14rem_1fr]"
          >
            <span className="text-sm font-medium">{toolTitle(tool.name)}</span>
            <span className="text-sm text-muted-foreground">{tool.description}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a role may do inside the studio. The role decides, so there is nothing to change here. */
export function StudioTools({ roleSlug }: { roleSlug: string }) {
  const [search, setSearch] = useState("");
  const toolsQ = useQuery({
    queryKey: ["studio", "role-tools"],
    queryFn: () => studioApi.get<RoleToolsResponse>("/role-tools"),
    staleTime: 60_000,
  });

  if (toolsQ.isLoading) return <Skeleton className="h-10 w-full" />;
  if (toolsQ.isError) {
    return (
      <LoadError
        what="the studio tools"
        error={toolsQ.error}
        onRetry={() => void toolsQ.refetch()}
      />
    );
  }

  const groups = toolsQ.data?.groups;
  const tools = [...(groups?.project_research ?? []), ...(groups?.system_config ?? [])];
  const isAllowed = (tool: RoleTool) => Boolean(tool.roles?.[roleSlug]);
  const allowed = tools.filter(isAllowed).length;
  const query = search.trim().toLowerCase();
  const found = tools.filter((tool) =>
    `${tool.full_name} ${toolTitle(tool.name)} ${tool.description}`.toLowerCase().includes(query)
  );

  return (
    <section aria-labelledby="studio-tools-title" className="space-y-2" data-testid="studio-tools">
      <h3 id="studio-tools-title" className="text-base font-semibold">
        Studio tools
      </h3>
      {tools.length > 0 && !toolsQ.data?.roles?.includes(roleSlug) ? (
        <p className="text-sm text-muted-foreground">
          Nothing. Only the four built-in roles can use the studio's own tools.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {allowed === tools.length
              ? `All ${tools.length} tools.`
              : `${allowed} of ${tools.length} tools. This is set by the role.`}
          </p>
          <Fold title="Show the tools">
            <div className="space-y-4">
              <SearchBox value={search} onChange={setSearch} label="Search studio tools" />
              {found.length === 0 && (
                <p className="text-sm text-muted-foreground">No tool matches "{search.trim()}".</p>
              )}
              <ToolRows title="Not allowed" tools={found.filter((tool) => !isAllowed(tool))} />
              <ToolRows title="Allowed" tools={found.filter(isAllowed)} />
            </div>
          </Fold>
        </>
      )}
    </section>
  );
}
