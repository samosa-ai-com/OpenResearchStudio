import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Empty, LoadError, SearchBox } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { sortRoles } from "@/features/clients/roles";
import { selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import {
  catalogKey,
  fetchEntries,
  fetchTotal,
  withAccess,
  type Access,
  type Entry,
  type EntryKind,
  type EntryList,
} from "./entries";
import { EntryDrawer } from "./EntryDrawer";
import { EntryGroups } from "./EntryGroups";
import type {
  AccessRuleBatchReplaceResponse,
  AccessRuleListResponse,
  AgentListResponse,
} from "./types";
import { buildUpdatedServerRules, formatTokens } from "./utils";

const KINDS: { kind: EntryKind; label: string; noun: (count: number) => string }[] = [
  { kind: "tool", label: "Tools", noun: (n) => plural(n, "tool") },
  { kind: "resource", label: "Files and data", noun: (n) => plural(n, "file") },
  { kind: "prompt", label: "Ready-made prompts", noun: (n) => plural(n, "prompt") },
];

export default function ToolsPage() {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<EntryKind>("tool");
  const [searchText, setSearchText] = useState("");
  const [roleId, setRoleId] = useState<string | null>(null);
  const [access, setAccess] = useState<Access>("all");
  const [opened, setOpened] = useState<Entry | null>(null);

  const agentsQ = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
  });
  const agents = sortRoles(agentsQ.data?.items ?? []);
  const severalDevices = new Set(agents.map((agent) => agent.machine_id)).size > 1;
  const nameOf = (agent: AgentListResponse["items"][number]) =>
    severalDevices ? `${agent.display_name} on ${agent.machine_display_name}` : agent.display_name;
  const agent = agents.find((a) => a.id === roleId);
  const role = agent ? { id: agent.id, name: nameOf(agent) } : null;

  const rulesQ = useQuery({
    queryKey: ["rules", roleId],
    enabled: roleId !== null,
    queryFn: () =>
      api.get<AccessRuleListResponse>("/api/v1/rules", {
        query: { scope_type: "agent", scope_id: roleId ?? undefined },
      }),
  });

  // Files and prompts are rare. Without any there is nothing to switch between.
  const totalsQ = useQuery({
    queryKey: ["catalog-totals"],
    queryFn: async () => {
      const totals = await Promise.all(KINDS.map((k) => fetchTotal(k.kind)));
      return Object.fromEntries(KINDS.map((k, i) => [k.kind, totals[i]]));
    },
  });
  const kinds = KINDS.filter((k) => k.kind === "tool" || (totalsQ.data?.[k.kind] ?? 0) > 0);
  const total = totalsQ.data?.[kind] ?? 0;

  const search = searchText.trim();
  const listQ = useQuery({
    queryKey: [...catalogKey(kind), roleId, access, search],
    queryFn: () => fetchEntries(kind, { search, roleId, access }),
    // While typing, keep what is there until the next answer comes.
    placeholderData: (previous, query) =>
      query?.queryKey[1] === kind && query.queryKey[2] === roleId ? previous : undefined,
  });
  const list = listQ.data;

  const allowM = useMutation({
    mutationFn: ({ entry, allowed }: { entry: Entry; allowed: boolean }) =>
      api.put<AccessRuleBatchReplaceResponse>(`/api/v1/rules/agent/${roleId}`, {
        server_id: entry.serverId,
        expected_policy_version: rulesQ.data?.policy_version ?? list?.summary?.policy_version,
        rules: buildUpdatedServerRules(
          rulesQ.data?.items ?? [],
          entry.serverId,
          entry.kind,
          entry.name,
          allowed
        ),
      }),
    onMutate: async ({ entry, allowed }) => {
      const queryKey = [...catalogKey(entry.kind), roleId];
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueriesData<EntryList>({ queryKey });
      queryClient.setQueriesData<EntryList>(
        { queryKey },
        (now) => now && withAccess(now, entry, allowed)
      );
      return before;
    },
    onSuccess: (_res, { entry, allowed }) =>
      pushToast(`${role?.name ?? "The role"} may ${allowed ? "now" : "no longer"} use ${entry.name}`),
    onError: (err, _vars, before) => {
      for (const [key, data] of before ?? []) queryClient.setQueryData(key, data);
      pushToast(`Could not save the change. ${err.message}`, "destructive");
    },
    // The next change needs the new version of the rules, so wait for them.
    onSettled: () => {
      for (const key of ["catalog", "rules-matrix", "agents"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      return queryClient.invalidateQueries({ queryKey: ["rules", roleId] });
    },
  });

  const { noun, label } = KINDS.find((k) => k.kind === kind)!;
  const summary = kind === "tool" ? list?.summary : null;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Tools Catalog</h1>
        <p className="text-sm text-muted-foreground">
          The tools that your servers offer. Open one to read about it or try it.
        </p>
      </div>

      {totalsQ.data && Object.values(totalsQ.data).every((n) => n === 0) ? (
        <Empty title="No tools yet">
          <p className="text-sm text-muted-foreground">
            They appear here once a server in{" "}
            <Link to="/servers" className={factLinkClass}>
              Upstream Tools
            </Link>{" "}
            has started.
          </p>
        </Empty>
      ) : (
        <>
          {kinds.length > 1 && (
            <div
              role="tablist"
              aria-label="What to show"
              onKeyDown={moveAndSelect}
              className="flex gap-1 overflow-x-auto border-b border-border"
            >
              {kinds.map((k) => (
                <button
                  key={k.kind}
                  type="button"
                  role="tab"
                  aria-selected={kind === k.kind}
                  tabIndex={kind === k.kind ? 0 : -1}
                  onClick={() => setKind(k.kind)}
                  className={cn(
                    "-mb-px shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    kind === k.kind
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
                  )}
                >
                  {k.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <SearchBox
              value={searchText}
              onChange={setSearchText}
              label={`Search ${label.toLowerCase()}`}
            />
            <select
              aria-label="Role"
              value={roleId ?? ""}
              onChange={(e) => {
                setRoleId(e.target.value || null);
                setAccess("all");
              }}
              className={cn(selectClass, "w-auto max-w-full")}
            >
              <option value="">For all roles</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  For {nameOf(a)}
                </option>
              ))}
            </select>
            {role && (
              <select
                aria-label="Allowed or not"
                value={access}
                onChange={(e) => setAccess(e.target.value as Access)}
                className={cn(selectClass, "w-auto")}
              >
                <option value="all">Allowed or not</option>
                <option value="visible">Allowed</option>
                <option value="hidden">Not allowed</option>
              </select>
            )}
          </div>

          {role && summary && (
            <p data-testid="preview-summary-bar" className="text-sm text-muted-foreground">
              {role.name} may use {summary.visible_tools_count} of{" "}
              {plural(summary.total_tools_count, "tool")}.
              {summary.estimated_schema_tokens > 0 &&
                ` Their descriptions fill ${formatTokens(summary.estimated_schema_tokens)} tokens of each chat.`}
              {summary.lazy_bm25_recommended &&
                " That is a lot. In Access & Roles you can let this role search for tools instead."}
            </p>
          )}

          {listQ.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : listQ.isError ? (
            <LoadError
              what="the catalog"
              error={listQ.error}
              onRetry={() => void listQ.refetch()}
            />
          ) : !list || list.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {search ? `Nothing matches "${search}".` : "Nothing to show."}
            </p>
          ) : (
            <>
              <EntryGroups
                entries={list.entries}
                showAll={search !== "" || access !== "all" || total <= 10}
                noun={noun}
                // Saving replaces all rules of a server, so the present ones have to be known.
                busy={allowM.isPending || rulesQ.isFetching || !rulesQ.data}
                onOpen={setOpened}
                onAllow={role ? (entry, allowed) => allowM.mutate({ entry, allowed }) : undefined}
              />
              {list.total > list.entries.length && (
                <p className="text-sm text-muted-foreground">
                  These are the first {list.entries.length} of {list.total}. Search to find the
                  others.
                </p>
              )}
            </>
          )}
        </>
      )}

      {opened && <EntryDrawer entry={opened} role={role} onClose={() => setOpened(null)} />}
    </div>
  );
}
