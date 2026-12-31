import { humanizeGateStatus } from "@/lib/labels";
import type { GateRow } from "./types";

/** "Approved by you on 31 Dec 2026". Empty while nothing was decided. */
export function signedBy(gate: GateRow): string {
  if (!gate.decided_by) return "";
  const who = gate.decided_by === "human" ? "you" : gate.decided_by;
  const when = gate.decided_at
    ? ` on ${new Date(gate.decided_at).toLocaleDateString(undefined, { dateStyle: "medium" })}`
    : "";
  if (gate.status === "delegated_approved") {
    return `Approved for you by ${who}${when}`;
  }
  return `${humanizeGateStatus(gate.status)} by ${who}${when}`;
}
