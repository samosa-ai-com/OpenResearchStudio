import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import type { AuditFilters, UpstreamServerDTO } from "./utils";

export function CallFilters({
  filters,
  servers,
  onChange,
}: {
  filters: AuditFilters;
  servers: UpstreamServerDTO[];
  onChange: <K extends keyof AuditFilters>(
    key: K,
    value: AuditFilters[K]
  ) => void;
}) {
  return (
    <Fold title="More filters" hint="server, type, dates">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Server">
          <select
            value={filters.server_slug}
            onChange={(event) => onChange("server_slug", event.target.value)}
            className={selectClass}
          >
            <option value="">All servers</option>
            {servers.map((server) => (
              <option key={server.id} value={server.slug}>
                {server.display_name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Request type">
          <Input
            value={filters.mcp_method}
            onChange={(event) => onChange("mcp_method", event.target.value)}
            placeholder="tools/call"
            className="font-mono"
          />
        </Field>
        <Field label="From">
          <Input
            type="date"
            value={filters.since}
            onChange={(event) => onChange("since", event.target.value)}
          />
        </Field>
        <Field label="Until">
          <Input
            type="date"
            value={filters.until}
            onChange={(event) => onChange("until", event.target.value)}
          />
        </Field>
      </div>
    </Fold>
  );
}
