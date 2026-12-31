import { api } from "@/lib/api";
import type {
  AgentVisibilityDTO,
  CapabilityType,
  PreviewSummaryDTO,
  PromptCatalogItemDTO,
  PromptCatalogListResponse,
  ResourceCatalogItemDTO,
  ResourceCatalogListResponse,
  ToolCatalogItemDTO,
  ToolCatalogListResponse,
} from "./types";
import { getHints } from "./utils";

export type EntryKind = Exclude<CapabilityType, "*">;

/** A tool, a file or a prompt: what the list and the switches need to know about it. */
export type Entry = {
  /** The name on its own server, which is also what the rules go by. */
  name: string;
  /** The name that agents see. */
  exposed: string;
  serverId: string;
  serverName: string;
  description: string | null;
  destructive: boolean;
  access: AgentVisibilityDTO | null;
} & (
  | { kind: "tool"; item: ToolCatalogItemDTO }
  | { kind: "resource"; item: ResourceCatalogItemDTO }
  | { kind: "prompt"; item: PromptCatalogItemDTO }
);

export interface EntryList {
  entries: Entry[];
  total: number;
  summary: PreviewSummaryDTO | null;
}

export type Access = "all" | "visible" | "hidden";

export interface CatalogFilter {
  search: string;
  roleId: string | null;
  access: Access;
}

type Item = ToolCatalogItemDTO | ResourceCatalogItemDTO | PromptCatalogItemDTO;

const shared = (item: Item) => ({
  serverId: item.server_id,
  serverName: item.server_display_name,
  access: item.preview ?? null,
});

const PATHS: Record<EntryKind, string> = {
  tool: "/api/v1/tools",
  resource: "/api/v1/resources",
  prompt: "/api/v1/prompts",
};

/** The first part of the key of every list of this kind. */
export const catalogKey = (kind: EntryKind) => ["catalog", kind] as const;

export function fetchTotal(kind: EntryKind): Promise<number> {
  return api.get<{ total: number }>(PATHS[kind], { query: { limit: 1 } }).then((res) => res.total);
}

export async function fetchEntries(
  kind: EntryKind,
  { search, roleId, access }: CatalogFilter
): Promise<EntryList> {
  const options = {
    query: {
      q: search || undefined,
      preview_agent_id: roleId || undefined,
      visibility: roleId ? access : undefined,
      limit: 200,
    },
  };
  let entries: Entry[];
  let answer: { total: number; preview_summary?: PreviewSummaryDTO | null };
  if (kind === "tool") {
    const res = await api.get<ToolCatalogListResponse>(PATHS.tool, options);
    answer = res;
    entries = res.items.map((item) => ({
      ...shared(item),
      kind,
      item,
      name: item.original_name,
      exposed: item.exposed_name,
      description: item.description ?? null,
      destructive: getHints(item.annotations).destructive,
    }));
  } else if (kind === "resource") {
    const res = await api.get<ResourceCatalogListResponse>(PATHS.resource, options);
    answer = res;
    entries = res.items.map((item) => ({
      ...shared(item),
      kind,
      item,
      name: item.original_uri,
      exposed: item.exposed_uri,
      description: item.description || item.title || item.name,
      destructive: false,
    }));
  } else {
    const res = await api.get<PromptCatalogListResponse>(PATHS.prompt, options);
    answer = res;
    entries = res.items.map((item) => ({
      ...shared(item),
      kind: "prompt" as const,
      item,
      name: item.original_name,
      exposed: item.exposed_name,
      description: item.description || item.title || null,
      destructive: false,
    }));
  }
  return { entries, total: answer.total, summary: answer.preview_summary ?? null };
}

/** The list as it looks once a role may, or may no longer, use this entry. */
export function withAccess(list: EntryList, changed: Entry, allowed: boolean): EntryList {
  let delta = 0;
  const entries = list.entries.map((entry) => {
    if (entry.serverId !== changed.serverId || entry.name !== changed.name || !entry.access) {
      return entry;
    }
    const visible = allowed && !entry.access.locked_by_machine_ceiling;
    if (visible !== entry.access.visible) delta += visible ? 1 : -1;
    return { ...entry, access: { ...entry.access, agent_allowed: allowed, visible } };
  });
  return {
    ...list,
    entries,
    summary: list.summary && {
      ...list.summary,
      visible_tools_count: Math.max(0, list.summary.visible_tools_count + delta),
    },
  };
}
