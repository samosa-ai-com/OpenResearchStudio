import { Status, type StatusTone } from "@/components/ui/status";
import { humanizeGateStatus } from "@/lib/labels";

const GATE_STATUS_TONE: Record<string, StatusTone> = {
  approved: "success",
  delegated_approved: "success",
  waived: "info",
  pending: "warning",
  revision_requested: "warning",
  rejected: "danger",
};

export function GateStatus({ status }: { status: string }) {
  return (
    <Status tone={GATE_STATUS_TONE[status] ?? "neutral"}>{humanizeGateStatus(status)}</Status>
  );
}
