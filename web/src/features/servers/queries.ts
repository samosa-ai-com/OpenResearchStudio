import type { QueryClient } from "@tanstack/react-query";
import { api, type ApiSchemas } from "@/lib/api";
import type { StartupMode, UpstreamServerDTO, UpstreamTransport } from "./utils";

export interface McpPresetDTO {
  id: string;
  slug: string;
  display_name: string;
  description: string;
  category: "data" | "literature" | "biomedical" | "web_code" | string;
  transport: UpstreamTransport;
  command: string | null;
  args: string[];
  url: string | null;
  env_refs: Record<string, string>;
  headers_refs: Record<string, string>;
  essential: boolean;
  requires_api_key: boolean;
  needs_path_config: boolean;
  startup_mode: StartupMode;
  tags: string[];
  docs_url: string | null;
  installed: boolean;
  runtime_ready: boolean;
  runtime_detail: string;
}

export const presetsQuery = {
  queryKey: ["mcp-presets"],
  queryFn: () =>
    api.get<{ presets?: McpPresetDTO[]; total: number }>("/api/v1/studio/mcp-presets"),
  retry: false,
} as const;

export type ServerListResponse = ApiSchemas["UpstreamServerListResponse"];

/** Puts a changed server into the list that is already on the page. */
export function updateServer(
  queryClient: QueryClient,
  matches: (server: UpstreamServerDTO) => boolean,
  change: (server: UpstreamServerDTO) => UpstreamServerDTO
) {
  queryClient.setQueryData<ServerListResponse>(
    ["servers"],
    (list) =>
      list && { ...list, items: list.items.map((s) => (matches(s) ? change(s) : s)) }
  );
}
