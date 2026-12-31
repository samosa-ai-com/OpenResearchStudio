import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { plural } from "@/lib/labels";
import { ChooseServers, type Outcome } from "./ChooseServers";
import { FindApps } from "./FindApps";
import { PasteConfig } from "./PasteConfig";
import { buildCommit, isDone, toRows, type ImportRow } from "./rows";
import type {
  ImportCommitResponse,
  ImportParseRequest,
  ImportParseResponse,
  ParseOrigin,
} from "./types";

interface Found {
  origin: ParseOrigin;
  parsed: ImportParseResponse;
}

export default function ImporterPage() {
  const queryClient = useQueryClient();
  const [found, setFound] = useState<Found | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const readM = useMutation({
    mutationFn: ({ request }: { request: ImportParseRequest; origin: ParseOrigin }) =>
      api.post<ImportParseResponse>("/api/v1/importers/parse", request),
    onSuccess: (parsed, { origin }) => {
      setFound({ origin, parsed });
      setRows(toRows(parsed.candidates ?? []));
    },
  });
  const reading = readM.isPending ? readM.variables.origin : null;
  const readProblem = (kind: ParseOrigin["kind"]) =>
    readM.isError && readM.variables.origin.kind === kind ? readM.error.message : null;

  const importM = useMutation({
    mutationFn: async ({ testFirst }: { testFirst: boolean }) => {
      if (!found) throw new Error("There is nothing to import.");
      const sent = rows.filter((row) => row.chosen && !isDone(row));
      const { body, unread } = buildCommit(sent, found.parsed, found.origin, testFirst);
      const response = await api.post<ImportCommitResponse>("/api/v1/importers/commit", body);
      return { response, sent, unread };
    },
    onSuccess: ({ response, sent, unread }) => {
      // The answers come in the order in which the servers were sent.
      const results = new Map(
        sent.map((row, i) => [row.candidate.source_key, response.results?.[i]])
      );
      setRows((now) =>
        now.map((row) => ({ ...row, result: results.get(row.candidate.source_key) ?? row.result }))
      );
      setOutcome({
        imported: response.imported_count,
        failed: response.failed_count,
        stored: response.secrets_created ?? [],
        unread: response.imported_count > 0 ? unread : [],
      });
      for (const key of ["servers", "mcp-presets"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      pushToast(
        response.failed_count > 0
          ? `Imported ${plural(response.imported_count, "server")}, ${response.failed_count} failed`
          : `Imported ${plural(response.imported_count, "server")}`,
        response.failed_count > 0 ? "destructive" : undefined
      );
    },
  });

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Import Config</h1>
        <p className="text-sm text-muted-foreground">
          Bring over the tool servers that you already use in another app.
        </p>
      </div>

      {found ? (
        <ChooseServers
          from={found.origin.kind === "local_scan" ? found.origin.displayName : "your file"}
          rows={rows}
          warnings={found.parsed.warnings ?? []}
          busy={importM.isPending}
          error={importM.isError ? importM.error.message : null}
          outcome={outcome}
          onChange={(index, patch) =>
            setRows((now) => now.map((row, i) => (i === index ? { ...row, ...patch } : row)))
          }
          onImport={(testFirst) => importM.mutate({ testFirst })}
          onBack={() => {
            setFound(null);
            setRows([]);
            setOutcome(null);
            readM.reset();
            importM.reset();
          }}
        />
      ) : (
        <>
          <div className="space-y-3">
            <FindApps
              busyWith={reading?.kind === "local_scan" ? reading.sourceId : null}
              onPick={(source) =>
                readM.mutate({
                  request: { source_id: source.source_id, format: "auto" },
                  origin: {
                    kind: "local_scan",
                    sourceId: source.source_id,
                    displayName: source.display_name,
                    path: source.path,
                  },
                })
              }
            />
            {readProblem("local_scan") && (
              <p role="alert" className="text-sm text-danger">
                Could not read these settings. {readProblem("local_scan")}
              </p>
            )}
          </div>
          <PasteConfig
            busy={reading?.kind === "inline"}
            error={
              readProblem("inline") && `Could not read these settings. ${readProblem("inline")}`
            }
            onRead={(content, format) =>
              readM.mutate({
                request: { content, format },
                origin: { kind: "inline", content },
              })
            }
          />
        </>
      )}
    </div>
  );
}
