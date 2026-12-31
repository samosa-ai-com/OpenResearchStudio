import type { ReactNode } from "react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { Status, Tag } from "@/components/ui/status";
import { classifyOriginIp, formatRelativeTime, type ClientTokenDTO } from "./utils";

function lastUse(token: ClientTokenDTO): string {
  if (!token.last_used_at) return "Never used";
  const origin = classifyOriginIp(token.last_ip);
  const from = origin?.isRemote ? ` from ${token.last_ip} (${origin.label})` : "";
  return `Used ${formatRelativeTime(token.last_used_at)}${from}`;
}

export function TokenRow({
  token,
  place,
  warning,
  actions,
}: {
  token: ClientTokenDTO;
  /** Which role and device it belongs to, where the page does not already say so. */
  place?: ReactNode;
  warning?: ReactNode;
  actions: MenuAction[];
}) {
  return (
    <li className="flex items-start gap-3 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm font-medium">{token.label}</span>
          {token.status !== "active" && (
            <Status tone={token.status === "expired" ? "warning" : "danger"} className="capitalize">
              {token.status}
            </Status>
          )}
          {warning}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {place}
          <Tag>{lastUse(token)}</Tag>
          {token.status === "active" && token.expires_at && (
            <Tag>Works until {new Date(token.expires_at).toLocaleDateString()}</Tag>
          )}
          <Tag className="font-mono" title="How the token starts">
            {token.token_prefix}
          </Tag>
        </div>
      </div>
      <ActionsMenu label={`Actions for token ${token.label}`} actions={actions} />
    </li>
  );
}
