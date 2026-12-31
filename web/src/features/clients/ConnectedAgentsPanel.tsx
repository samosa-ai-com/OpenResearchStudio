import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError, SearchBox, TextButton } from "@/components/ui/listParts";
import { factLinkClass, Status } from "@/components/ui/status";
import { api } from "@/lib/api";
import { plural } from "@/lib/labels";
import { useSseEvent } from "@/lib/sse";
import { SafeLink } from "./SafeLink";
import { TokenRow } from "./TokenRow";
import { useTokenActions } from "./useTokenActions";
import {
  classifyOriginIp,
  type GlobalClientTokenDTO,
  type GlobalClientTokenListResponse,
} from "./utils";

/** Fewer than this and the list is its own overview. */
const SEARCH_FROM = 6;

/** The one thing about a connection that needs attention, if any. */
function warningFor(token: GlobalClientTokenDTO) {
  if (token.status !== "active") return null;
  if (!token.machine_enabled) return <Status tone="danger">Device is blocked</Status>;
  if (!token.agent_enabled) return <Status tone="danger">Role is switched off</Status>;
  if (token.machine_slug === "local" && classifyOriginIp(token.last_ip)?.isRemote) {
    return (
      <Status
        tone="warning"
        title="Add that computer as its own device, so you can block it separately."
      >
        Used from another computer
      </Status>
    );
  }
  return null;
}

/** Every token of the studio, whatever role it belongs to. Shows nothing until there is one. */
export function ConnectedAgentsPanel() {
  const queryClient = useQueryClient();
  const [showOld, setShowOld] = useState(false);
  const [search, setSearch] = useState("");
  const { actionsFor, dialogs } = useTokenActions();

  const tokensQ = useQuery({
    queryKey: ["all-tokens"],
    queryFn: () =>
      api.get<GlobalClientTokenListResponse>("/api/v1/tokens", {
        query: { include_revoked: true },
      }),
  });
  useSseEvent(
    "client.connected",
    useCallback(() => {
      for (const key of ["all-tokens", "agents", "machines"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    }, [queryClient])
  );

  if (tokensQ.isError) {
    return (
      <LoadError
        what="your connections"
        error={tokensQ.error}
        onRetry={() => void tokensQ.refetch()}
      />
    );
  }
  const tokens = tokensQ.data?.items ?? [];
  if (tokens.length === 0) return dialogs;

  const working = tokens.filter((token) => token.status === "active");
  const old = tokens.filter((token) => token.status !== "active");
  const query = search.trim().toLowerCase();
  const shown = (showOld ? [...working, ...old] : working).filter((token) =>
    [
      token.label,
      token.token_prefix,
      token.machine_display_name,
      token.agent_display_name,
      token.last_ip,
    ]
      .join(" ")
      .toLowerCase()
      .includes(query)
  );

  return (
    <section
      aria-labelledby="connections-title"
      data-testid="connected-agents-panel"
      className="space-y-3"
    >
      <h2 id="connections-title" className="text-base font-semibold">
        Your connections
      </h2>
      {tokens.length >= SEARCH_FROM && (
        <SearchBox value={search} onChange={setSearch} label="Search connections" />
      )}
      {shown.length > 0 ? (
        <ul className="divide-y divide-border border-y border-border">
          {shown.map((token) => (
            <TokenRow
              key={token.id}
              token={token}
              place={
                <SafeLink
                  to={`/clients?machine=${encodeURIComponent(token.machine_id)}&agent=${encodeURIComponent(token.agent_id)}`}
                  className={factLinkClass}
                >
                  {token.agent_display_name} on {token.machine_display_name}
                </SafeLink>
              }
              warning={warningFor(token)}
              actions={actionsFor(token)}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {query ? `Nothing matches "${search.trim()}".` : "None at the moment."}
        </p>
      )}
      {old.length > 0 && (
        <TextButton onClick={() => setShowOld((was) => !was)}>
          {showOld ? "Hide old connections" : `Show ${plural(old.length, "old connection")}`}
        </TextButton>
      )}
      {dialogs}
    </section>
  );
}
