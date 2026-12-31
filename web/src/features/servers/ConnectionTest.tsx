import { useState } from "react";
import { CheckCircle2, Loader2, MinusCircle, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TextButton } from "@/components/ui/listParts";
import { Status } from "@/components/ui/status";
import { plural } from "@/lib/labels";
import { formatLatencyMs, type ServerTestResponseDTO, type TestStageDTO } from "./utils";

const STAGES: Record<TestStageDTO["stage"], string> = {
  resolve: "Found the program or address",
  connect: "Connected to it",
  initialize: "It answered",
  discover: "It listed its tools",
};

function StageRow({ stage }: { stage: TestStageDTO }) {
  const failed = stage.status === "failed";
  const [open, setOpen] = useState(false);
  const extra = [
    ...(stage.diagnostics ?? []),
    ...(stage.detail && Object.keys(stage.detail).length > 0
      ? [JSON.stringify(stage.detail, null, 2)]
      : []),
  ];
  return (
    <li data-testid={`tester-stage-${stage.stage}`} className="flex items-start gap-2.5 py-2">
      {stage.status === "passed" ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Passed" />
      ) : failed ? (
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-label="Failed" />
      ) : (
        <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-label="Skipped" />
      )}
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span className={stage.status === "skipped" ? "text-muted-foreground" : "font-medium"}>
            {STAGES[stage.stage] ?? stage.stage}
          </span>
          {extra.length > 0 && (
            <TextButton
              aria-expanded={open}
              onClick={() => setOpen((was) => !was)}
              className="text-xs text-muted-foreground"
            >
              {open ? "Hide details" : "Details"}
              <span className="sr-only"> of {stage.stage}</span>
            </TextButton>
          )}
        </div>
        {failed && (
          <p className="whitespace-pre-wrap break-words text-danger">
            {stage.error || stage.summary}
          </p>
        )}
        {open && (
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
            {[stage.summary, ...extra].join("\n")}
          </pre>
        )}
      </div>
    </li>
  );
}

/** Starts a server once, apart from the ones in use, and says how far that got. */
export function ConnectionTest({
  result,
  isTesting,
  error,
  onRun,
}: {
  result: ServerTestResponseDTO | null;
  isTesting: boolean;
  error: string | null;
  onRun: () => void;
}) {
  const tools = result?.discovered?.tools ?? [];
  return (
    <div data-testid="live-tester-panel" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="button" variant="outline" size="sm" onClick={onRun} disabled={isTesting}>
          {isTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {isTesting ? "Testing..." : result || error ? "Test again" : "Test connection"}
        </Button>
        {!isTesting && result && (
          <Status tone={result.ok ? "success" : "danger"}>
            {result.ok
              ? `It works: ${plural(tools.length, "tool")}, ${formatLatencyMs(result.total_duration_ms)}`
              : "It does not work"}
          </Status>
        )}
      </div>
      {!isTesting && error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {!isTesting && result && (
        <ul className="divide-y divide-border">
          {result.stages.map((stage) => (
            <StageRow key={stage.stage} stage={stage} />
          ))}
        </ul>
      )}
      {!isTesting && tools.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer rounded-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Show the tools
          </summary>
          <p className="mt-2 break-words font-mono text-xs leading-relaxed text-muted-foreground">
            {tools.map((tool) => tool.original_name).join(", ")}
          </p>
        </details>
      )}
    </div>
  );
}
