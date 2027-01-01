import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiClientError, api } from "@/lib/api";
import { plural } from "@/lib/labels";
import { pushToast } from "@/components/ui/toast";
import { CommitSummary } from "./CommitSummary";
import { ConfigInputZone } from "./ConfigInputZone";
import { LocalScanPanel } from "./LocalScanPanel";
import { ReviewTable } from "./ReviewTable";
import type {
  CandidateRowState,
  ImportCandidate,
  ImportCommitItem,
  ImportCommitRequest,
  ImportCommitResponse,
  ImportCommitResult,
  ImportFormat,
  ImportParseRequest,
  ImportParseResponse,
  LocalScanResponse,
  LocalScanSource,
  ParseOrigin,
  RowAction,
} from "./types";
import { extractSecretValueFromContent, rewriteSecretRef } from "./utils";

function buildRowStates(candidates: ImportCandidate[]): CandidateRowState[] {
  return candidates.map((candidate) => ({
    candidate,
    action: candidate.default_action,
    renameSlug: candidate.suggested_rename_slug ?? `${candidate.slug}-2`,
    secrets: (candidate.detected_secrets ?? []).map((sec) => ({
      id: `${sec.field}:${sec.key}`,
      field: sec.field,
      key: sec.key,
      originalSecretName: sec.secret_name,
      secretName: sec.secret_name,
      maskedPreview: sec.masked_preview,
      alreadyInVault: sec.already_in_vault,
      reason: sec.reason,
      promote: !sec.already_in_vault,
    })),
  }));
}

function toErrorPair(err: unknown, fallback: string): { code: string; message: string } {
  if (err instanceof ApiClientError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    return { code: "ERROR", message: err.message };
  }
  return { code: "ERROR", message: fallback };
}

export interface ImporterPageProps {
  embedded?: boolean;
}

export default function ImporterPage({ embedded = false }: ImporterPageProps = {}) {
  const queryClient = useQueryClient();
  // Local scan state
  const [sourceTab, setSourceTab] = useState<"scan" | "paste">("scan");
  const [sourceCollapsed, setSourceCollapsed] = useState(false);

  const [scanSources, setScanSources] = useState<LocalScanSource[] | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [parsingSourceId, setParsingSourceId] = useState<string | null>(null);

  // Paste / drop state
  const [rawContent, setRawContent] = useState("");
  const [format, setFormat] = useState<ImportFormat>("auto");
  const [droppedFileName, setDroppedFileName] = useState<string | null>(null);
  const [isParsingInline, setIsParsingInline] = useState(false);
  const [parseError, setParseError] = useState<{ code: string; message: string } | null>(
    null
  );

  // Review & commit state
  const [parseOrigin, setParseOrigin] = useState<ParseOrigin | null>(null);
  const [parseResult, setParseResult] = useState<ImportParseResponse | null>(null);
  const [rows, setRows] = useState<CandidateRowState[]>([]);
  const [isCommitting, setIsCommitting] = useState(false);
  const [commitError, setCommitError] = useState<{ code: string; message: string } | null>(
    null
  );
  const [commitResponse, setCommitResponse] = useState<ImportCommitResponse | null>(null);

  const commitResultsBySlug = useMemo(() => {
    const map: Record<string, ImportCommitResult> = {};
    for (const res of commitResponse?.results ?? []) {
      map[res.slug] = res;
    }
    return map;
  }, [commitResponse]);

  async function handleLocalScan() {
    setIsScanning(true);
    setScanError(null);
    try {
      const res = await api.get<LocalScanResponse>("/api/v1/importers/local-scan");
      setScanSources(res.sources);
    } catch (err) {
      setScanError(toErrorPair(err, "Local scan failed.").message);
    } finally {
      setIsScanning(false);
    }
  }

  async function handleParseSource(source: LocalScanSource) {
    setParsingSourceId(source.source_id);
    setParseError(null);
    setCommitError(null);
    setCommitResponse(null);
    try {
      const payload: ImportParseRequest = {
        source_id: source.source_id,
        format: "auto",
      };
      const res = await api.post<ImportParseResponse>(
        "/api/v1/importers/parse",
        payload
      );
      setParseOrigin({
        kind: "local_scan",
        sourceId: source.source_id,
        displayName: source.display_name,
        path: source.path,
      });
      setParseResult(res);
      setRows(buildRowStates(res.candidates ?? []));
      setSourceCollapsed(true);
    } catch (err) {
      setParseError(toErrorPair(err, "Failed to parse local config."));
    } finally {
      setParsingSourceId(null);
    }
  }

  async function handleParseInline() {
    if (!rawContent.trim()) return;
    setIsParsingInline(true);
    setParseError(null);
    setCommitError(null);
    setCommitResponse(null);
    try {
      const payload: ImportParseRequest = {
        content: rawContent,
        format,
      };
      const res = await api.post<ImportParseResponse>(
        "/api/v1/importers/parse",
        payload
      );
      setParseOrigin({ kind: "inline", content: rawContent });
      setParseResult(res);
      setRows(buildRowStates(res.candidates ?? []));
      setSourceCollapsed(true);
      setRawContent("");
      setDroppedFileName(null);
    } catch (err) {
      setParseError(toErrorPair(err, "Failed to parse configuration."));
    } finally {
      setIsParsingInline(false);
    }
  }

  function handleClearInline() {
    setRawContent("");
    setDroppedFileName(null);
    setParseError(null);
    if (parseOrigin?.kind === "inline") {
      setParseOrigin(null);
      setParseResult(null);
      setRows([]);
      setCommitResponse(null);
      setCommitError(null);
    }
  }

  function handleActionChange(sourceKey: string, action: RowAction) {
    setRows((prev) =>
      prev.map((row) =>
        row.candidate.source_key === sourceKey ? { ...row, action } : row
      )
    );
  }

  function handleRenameSlugChange(sourceKey: string, nextSlug: string) {
    setRows((prev) =>
      prev.map((row) =>
        row.candidate.source_key === sourceKey
          ? { ...row, renameSlug: nextSlug }
          : row
      )
    );
  }

  function handleToggleSecretPromote(sourceKey: string, secretId: string) {
    setRows((prev) =>
      prev.map((row) =>
        row.candidate.source_key === sourceKey
          ? {
              ...row,
              secrets: row.secrets.map((sec) =>
                sec.id === secretId ? { ...sec, promote: !sec.promote } : sec
              ),
            }
          : row
      )
    );
  }

  function handleSecretNameChange(
    sourceKey: string,
    secretId: string,
    nextName: string
  ) {
    setRows((prev) =>
      prev.map((row) =>
        row.candidate.source_key === sourceKey
          ? {
              ...row,
              secrets: row.secrets.map((sec) =>
                sec.id === secretId ? { ...sec, secretName: nextName } : sec
              ),
            }
          : row
      )
    );
  }

  async function handleCommit(testBeforeImport: boolean) {
    if (!parseResult || !parseOrigin) return;
    setIsCommitting(true);
    setCommitError(null);

    try {
      const createSecrets: NonNullable<ImportCommitRequest["create_secrets"]> = [];
      const promoteLocalSecrets: NonNullable<
        ImportCommitRequest["promote_local_secrets"]
      > = [];
      const seenSecretNames = new Set<string>();

      const items: ImportCommitItem[] = rows.map((row) => {
        const { candidate, action, renameSlug, secrets } = row;
        let envRefs = { ...(candidate.env_refs ?? {}) };
        let headersRefs = { ...(candidate.headers_refs ?? {}) };

        if (action !== "skip") {
          for (const sec of secrets) {
            if (!sec.promote) continue;
            const trimmedName = sec.secretName.trim();
            if (!trimmedName) continue;

            if (trimmedName !== sec.originalSecretName) {
              if (sec.field === "env_refs") {
                envRefs = rewriteSecretRef(envRefs, sec.key, trimmedName);
              } else {
                headersRefs = rewriteSecretRef(headersRefs, sec.key, trimmedName);
              }
            }

            if (!seenSecretNames.has(trimmedName)) {
              if (parseOrigin.kind === "local_scan") {
                seenSecretNames.add(trimmedName);
                promoteLocalSecrets.push({
                  source_id: parseOrigin.sourceId,
                  source_key: candidate.source_key,
                  field: sec.field,
                  key: sec.key,
                  secret_name: trimmedName,
                });
              } else {
                const rawSecretVal = extractSecretValueFromContent(
                  parseOrigin.content,
                  parseResult.detected_format,
                  candidate.source_key,
                  sec.field,
                  sec.key
                );
                if (rawSecretVal !== null) {
                  const cleanedVal =
                    sec.field === "headers_refs"
                      ? rawSecretVal.replace(/^Bearer\s+/i, "")
                      : rawSecretVal;
                  seenSecretNames.add(trimmedName);
                  createSecrets.push({
                    name: trimmedName,
                    value: cleanedVal,
                  });
                }
              }
            }
          }
        }

        const effectiveSlug =
          action === "rename"
            ? renameSlug.trim() || candidate.slug
            : candidate.slug;

        return {
          action,
          slug: effectiveSlug,
          display_name: candidate.display_name,
          transport: candidate.transport,
          command: candidate.command ?? null,
          args: candidate.args ?? [],
          cwd: candidate.cwd ?? null,
          env_refs: envRefs,
          url: candidate.url ?? null,
          headers_refs: headersRefs,
          session_mode: candidate.session_mode,
          startup_mode: candidate.startup_mode,
          enabled: true,
        };
      });

      const payload: ImportCommitRequest = {
        items,
        create_secrets: createSecrets,
        promote_local_secrets: promoteLocalSecrets,
        test_before_import: testBeforeImport,
        commit_on_test_failure: false,
      };

      const res = await api.post<ImportCommitResponse>(
        "/api/v1/importers/commit",
        payload
      );
      setCommitResponse(res);
      if (res.imported_count > 0 || (res.secrets_created?.length ?? 0) > 0) {
        void queryClient.invalidateQueries({ queryKey: ["servers"] });
        void queryClient.invalidateQueries({ queryKey: ["mcp-presets"] });
        void queryClient.invalidateQueries({ queryKey: ["tools"] });
        void queryClient.invalidateQueries({ queryKey: ["resources"] });
        void queryClient.invalidateQueries({ queryKey: ["prompts"] });
        void queryClient.invalidateQueries({ queryKey: ["secrets"] });
      }

      if (res.failed_count > 0) {
        pushToast(
          `Imported ${plural(res.imported_count, "server")}, ${res.failed_count} failed`,
          "destructive"
        );
      } else {
        pushToast(`Imported ${plural(res.imported_count, "server")}`);
      }
    } catch (err) {
      setCommitError(toErrorPair(err, "Failed to commit imported servers."));
    } finally {
      setIsCommitting(false);
    }
  }

  return (
    <div className="space-y-5">
      {!embedded ? (
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Config Importer
          </h1>
          <p className="text-sm text-muted-foreground">
            Discover local MCP client configurations or paste/drop a config file
            to extract secrets into the Vault, resolve slug collisions, and
            hot-reload servers into the gateway.
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Discover local MCP client configurations or paste/drop a config file to extract secrets into the Vault, resolve slug collisions, and hot-reload servers into the gateway.
        </p>
      )}

      {parseResult && sourceCollapsed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-4 py-2.5 text-xs">
          <span className="text-foreground">
            Loaded <strong>{rows.length}</strong>{" "}
            {rows.length === 1 ? "server" : "servers"} ({parseResult.detected_format}) — review and import below.
          </span>
          <button
            type="button"
            onClick={() => setSourceCollapsed(false)}
            className="font-medium text-primary hover:underline"
          >
            Change source
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div
            role="tablist"
            aria-label="Import source"
            className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === "scan"}
              onClick={() => setSourceTab("scan")}
              className={`rounded px-3 py-1.5 font-medium transition-colors ${
                sourceTab === "scan"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Scan This Computer
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === "paste"}
              onClick={() => setSourceTab("paste")}
              className={`rounded px-3 py-1.5 font-medium transition-colors ${
                sourceTab === "paste"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Paste or Upload Config
            </button>
          </div>

          {sourceTab === "scan" ? (
            <LocalScanPanel
              sources={scanSources}
              isScanning={isScanning}
              scanError={scanError}
              parsingSourceId={parsingSourceId}
              activeSourceId={
                parseOrigin?.kind === "local_scan" ? parseOrigin.sourceId : null
              }
              onScan={handleLocalScan}
              onParseSource={handleParseSource}
            />
          ) : (
            <ConfigInputZone
              content={rawContent}
              format={format}
              droppedFileName={droppedFileName}
              isParsing={isParsingInline}
              parseError={parseError}
              onContentChange={(next, fileName) => {
                setRawContent(next);
                if (fileName !== undefined) setDroppedFileName(fileName);
                if (parseError) setParseError(null);
              }}
              onFormatChange={setFormat}
              onParse={handleParseInline}
              onClear={handleClearInline}
            />
          )}
        </div>
      )}

      {parseResult && (
        <ReviewTable
          detectedFormat={parseResult.detected_format}
          warnings={parseResult.warnings ?? []}
          rows={rows}
          isCommitting={isCommitting}
          commitError={commitError}
          commitResultsBySlug={commitResultsBySlug}
          onActionChange={handleActionChange}
          onRenameSlugChange={handleRenameSlugChange}
          onToggleSecretPromote={handleToggleSecretPromote}
          onSecretNameChange={handleSecretNameChange}
          onCommit={handleCommit}
        />
      )}

      {commitResponse && <CommitSummary response={commitResponse} />}
    </div>
  );
}
