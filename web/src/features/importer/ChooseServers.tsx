import { useState } from "react";
import { Link } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { TextButton } from "@/components/ui/listParts";
import { factLinkClass, Status } from "@/components/ui/status";
import { Field } from "@/features/studio/pipeline/Field";
import { joinCommandLine } from "@/features/servers/utils";
import { joinWords, plural } from "@/lib/labels";
import { isDone, type FoundSecret, type ImportRow } from "./rows";

/** What the last import did, apart from what each row says itself. */
export interface Outcome {
  imported: number;
  failed: number;
  stored: string[];
  unread: string[];
}

export function ChooseServers({
  from,
  rows,
  warnings,
  busy,
  error,
  outcome,
  onChange,
  onImport,
  onBack,
}: {
  from: string;
  rows: ImportRow[];
  warnings: string[];
  busy: boolean;
  error: string | null;
  outcome: Outcome | null;
  onChange: (index: number, patch: Partial<ImportRow>) => void;
  onImport: (testFirst: boolean) => void;
  onBack: () => void;
}) {
  const [testFirst, setTestFirst] = useState(true);
  const count = rows.filter((row) => row.chosen && !isDone(row)).length;
  const allDone = rows.length > 0 && rows.every(isDone);

  return (
    <section aria-labelledby="choose-title" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="choose-title" className="text-base font-semibold">
          {rows.length > 0 ? "Servers" : "No servers"} in {from}
        </h2>
        <TextButton onClick={onBack} disabled={busy}>
          Import from somewhere else
        </TextButton>
      </div>

      {warnings.length > 0 && (
        <ul className="space-y-1 text-sm text-warning">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {outcome && <OutcomeLine outcome={outcome} />}

      {rows.length > 0 && (
        <ul className="divide-y divide-border border-y border-border">
          {rows.map((row, index) => (
            <Row
              key={row.candidate.source_key}
              row={row}
              busy={busy}
              onChange={(patch) => onChange(index, patch)}
            />
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {rows.length > 0 && !allDone && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <Button type="button" disabled={busy || count === 0} onClick={() => onImport(testFirst)}>
            {busy ? "Importing..." : count > 0 ? `Import ${plural(count, "server")}` : "Import"}
          </Button>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={testFirst}
              disabled={busy}
              onChange={(e) => setTestFirst(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            Test each one first and leave out those that fail
          </label>
        </div>
      )}
    </section>
  );
}

function OutcomeLine({ outcome }: { outcome: Outcome }) {
  const { imported, failed, stored, unread } = outcome;
  return (
    <div role="status" data-testid="importer-commit-summary" className="space-y-1 text-sm">
      <div className="flex flex-wrap items-center gap-x-4">
        {imported > 0 && (
          <Status tone="success" className="text-sm">
            Imported {plural(imported, "server")}
          </Status>
        )}
        {failed > 0 && (
          <Status tone="danger" className="text-sm">
            {failed} did not work
          </Status>
        )}
      </div>
      {imported > 0 && (
        <p className="text-muted-foreground">
          Next, choose who may use {imported === 1 ? "it" : "them"} in{" "}
          <Link to="/clients" className={factLinkClass}>
            Access &amp; Roles
          </Link>
          . To change or switch off a server, go to{" "}
          <Link to="/servers" className={factLinkClass}>
            Upstream Tools
          </Link>
          .
        </p>
      )}
      {stored.length > 0 && (
        <p className="text-muted-foreground">Stored in the vault: {joinWords(stored)}</p>
      )}
      {unread.length > 0 && (
        <p className="text-warning">
          Not stored, because the value could not be read: {joinWords(unread)}. Store it when you
          edit the server.
        </p>
      )}
    </div>
  );
}

function Row({
  row,
  busy,
  onChange,
}: {
  row: ImportRow;
  busy: boolean;
  onChange: (patch: Partial<ImportRow>) => void;
}) {
  const { candidate, result } = row;
  const done = isDone(row);
  const name = candidate.display_name;
  const settings = [
    ...Object.entries(candidate.env_refs ?? {}).map(([key, value]) => `${key}=${value}`),
    ...Object.entries(candidate.headers_refs ?? {}).map(([key, value]) => `${key}: ${value}`),
  ];
  const shortName = (
    <Field label={row.taken ? "Add it with this short name" : "Short name, put before its tools"}>
      <Input
        value={row.slug}
        disabled={busy}
        aria-label={`Short name for ${name}`}
        onChange={(e) => onChange({ slug: e.target.value })}
        className="max-w-xs font-mono text-xs"
      />
    </Field>
  );

  return (
    <li data-testid={`importer-row-${candidate.source_key}`} className="space-y-3 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {done ? (
          <span className="text-sm font-medium">{name}</span>
        ) : (
          <label className="flex items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={row.chosen}
              disabled={busy}
              onChange={(e) => onChange({ chosen: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
            {name}
          </label>
        )}
        {busy && row.chosen && !done ? (
          <Status tone="info" data-testid={`row-spinner-${candidate.source_key}`}>
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            Importing
          </Status>
        ) : done ? (
          <Status tone="success">Imported</Status>
        ) : result?.status === "failed" ? (
          <Status tone="danger">Did not work</Status>
        ) : (
          row.taken && <Status tone="warning">You already have one with this name</Status>
        )}
      </div>

      {!done && (
        <div className="space-y-3 pl-7">
          {result?.error && <p className="break-words text-sm text-danger">{result.error}</p>}
          {row.chosen && row.taken && shortName}
          {row.chosen && row.secrets.length > 0 && (
            <ul data-testid={`secrets-callout-${candidate.source_key}`} className="space-y-3">
              {row.secrets.map((secret, i) => (
                <SecretLine
                  key={`${secret.field}:${secret.key}`}
                  secret={secret}
                  busy={busy}
                  onChange={(patch) =>
                    onChange({
                      secrets: row.secrets.map((s, at) => (at === i ? { ...s, ...patch } : s)),
                    })
                  }
                />
              ))}
            </ul>
          )}
          <Fold title="Details">
            <div className="space-y-3">
              <p className="break-all font-mono text-xs text-muted-foreground">
                {candidate.transport === "stdio"
                  ? joinCommandLine(candidate.command ?? "", candidate.args ?? [])
                  : candidate.url}
              </p>
              {settings.map((line) => (
                <p key={line} className="break-all font-mono text-xs text-muted-foreground">
                  {line}
                </p>
              ))}
              {row.chosen && !row.taken && shortName}
            </div>
          </Fold>
        </div>
      )}
    </li>
  );
}

function SecretLine({
  secret,
  busy,
  onChange,
}: {
  secret: FoundSecret;
  busy: boolean;
  onChange: (patch: Partial<FoundSecret>) => void;
}) {
  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <label className="flex min-w-0 items-center gap-2">
          <input
            type="checkbox"
            checked={secret.store}
            disabled={busy}
            aria-label={`Store ${secret.key} in the vault`}
            onChange={(e) => onChange({ store: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-primary"
          />
          <span className="min-w-0">
            {secret.alreadyStored ? "Replace the stored" : "Store"}{" "}
            <code className="break-all font-mono text-xs">{secret.key}</code>{" "}
            <span className="font-mono text-xs text-muted-foreground">{secret.masked}</span>
            {secret.store && !secret.alreadyStored && " in the vault as"}
            {secret.store && secret.alreadyStored && " named"}
          </span>
        </label>
        {secret.store && (
          <Input
            aria-label={`Name in the vault for ${secret.key}`}
            value={secret.name}
            disabled={busy}
            onChange={(e) => onChange({ name: e.target.value })}
            className="h-8 w-80 max-w-full font-mono text-xs"
          />
        )}
      </div>
      {!secret.store && (
        <p className="pl-6 text-sm text-muted-foreground">
          {secret.alreadyStored
            ? `Uses the ${secret.suggestedName} that is already in your vault.`
            : `The server needs it. Store ${secret.suggestedName} in the vault yourself.`}
        </p>
      )}
    </li>
  );
}
