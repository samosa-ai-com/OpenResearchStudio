import { useState } from "react";
import { ChevronRight, Lock } from "lucide-react";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import type { Entry } from "./entries";

/** One line per server; its tools appear when it is opened, or when a search finds them. */
export function EntryGroups({
  entries,
  showAll,
  noun,
  onOpen,
  onAllow,
  busy,
}: {
  entries: Entry[];
  showAll: boolean;
  /** "19 tools" */
  noun: (count: number) => string;
  onOpen: (entry: Entry) => void;
  /** Given while a role is chosen. */
  onAllow?: (entry: Entry, allowed: boolean) => void;
  busy: boolean;
}) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    groups.set(entry.serverId, [...(groups.get(entry.serverId) ?? []), entry]);
  }

  return (
    <ul className="divide-y divide-border border-y border-border">
      {[...groups].map(([serverId, group]) => {
        const forced = showAll || groups.size === 1;
        const open = forced || opened.has(serverId);
        const listId = `catalog-${serverId}`;
        const allowed = group.filter((entry) => entry.access?.visible).length;
        const heading = (
          <>
            <span className="text-sm font-medium">{group[0].serverName}</span>
            <span className="text-sm text-muted-foreground">
              {onAllow ? `${allowed} of ${noun(group.length)} allowed` : noun(group.length)}
            </span>
          </>
        );
        return (
          <li key={serverId}>
            <h2>
              {forced ? (
                <span className="flex flex-wrap items-baseline gap-x-3 py-3">{heading}</span>
              ) : (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={listId}
                  onClick={() =>
                    setOpened((was) => {
                      const next = new Set(was);
                      if (!next.delete(serverId)) next.add(serverId);
                      return next;
                    })
                  }
                  className="flex w-full items-center gap-2 rounded-md py-3 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronRight
                    className={cn("h-4 w-4 shrink-0 text-muted-foreground", open && "rotate-90")}
                    aria-hidden="true"
                  />
                  <span className="flex flex-wrap items-baseline gap-x-3">{heading}</span>
                </button>
              )}
            </h2>
            {open && (
              <ul id={listId} className={cn("pb-3", !forced && "pl-6")}>
                {group.map((entry) => (
                  <EntryRow
                    key={entry.exposed}
                    entry={entry}
                    busy={busy}
                    onOpen={() => onOpen(entry)}
                    onAllow={onAllow && ((value) => onAllow(entry, value))}
                  />
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function EntryRow({
  entry,
  busy,
  onOpen,
  onAllow,
}: {
  entry: Entry;
  busy: boolean;
  onOpen: () => void;
  onAllow?: (allowed: boolean) => void;
}) {
  const locked = entry.access?.locked_by_machine_ceiling ?? false;
  return (
    <li className="flex items-start gap-1">
      {onAllow && entry.access && (
        <label className="flex h-10 w-8 shrink-0 cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            checked={!locked && entry.access.agent_allowed}
            disabled={locked || busy}
            aria-label={`Allow ${entry.name}`}
            onChange={(e) => onAllow(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
        </label>
      )}
      <button
        type="button"
        onClick={onOpen}
        className="group min-w-0 flex-1 rounded-md px-2 py-2 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex flex-wrap items-center gap-x-3">
          <span className="break-all font-mono text-xs font-medium group-hover:underline">
            {entry.name}
          </span>
          {entry.destructive && <Status tone="danger">Can delete or overwrite</Status>}
          {onAllow && locked && (
            <Status tone="warning">
              <Lock className="h-3 w-3" aria-hidden="true" />
              Blocked for this device
            </Status>
          )}
        </span>
        {entry.description && (
          <span className="block truncate text-sm text-muted-foreground">{entry.description}</span>
        )}
      </button>
    </li>
  );
}
