import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { TextButton } from "@/components/ui/listParts";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { useDialog } from "@/lib/useDialog";
import type { Entry } from "./entries";
import { TryTool } from "./TryTool";
import type { PromptCatalogItemDTO } from "./types";
import { formatTokens, getHints } from "./utils";

/** Everything about one tool, file or prompt. Mount it to open it. */
export function EntryDrawer({
  entry,
  role,
  onClose,
}: {
  entry: Entry;
  role: { id: string; name: string } | null;
  onClose: () => void;
}) {
  const dialogRef = useDialog({ open: true, onClose });
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="entry-title"
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-xs focus:outline-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-border bg-card text-card-foreground shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id="entry-title" className="break-all font-mono text-base font-semibold">
              {entry.name}
            </h2>
            <div className="flex flex-wrap items-center gap-x-3">
              <Tag>{entry.serverName}</Tag>
              {entry.destructive && <Status tone="danger">Can delete or overwrite</Status>}
              {role && entry.access && (
                <Status tone={entry.access.visible ? "success" : "neutral"}>
                  {role.name} {entry.access.visible ? "may use it" : "may not use it"}
                </Status>
              )}
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {entry.description && (
            <p className="whitespace-pre-line break-words text-sm">{entry.description}</p>
          )}
          {entry.kind === "tool" && <TryTool tool={entry.item} role={role} />}
          {entry.kind === "prompt" && <PromptArguments prompt={entry.item} />}
          <Fold title="Details" hint={entry.kind === "tool" ? "full name, size, definition" : "full name"}>
            <Facts entry={entry} />
          </Fold>
        </div>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

function Facts({ entry }: { entry: Entry }) {
  const tool = entry.kind === "tool" ? entry.item : null;
  const resource = entry.kind === "resource" ? entry.item : null;
  const { known, other } = getHints(tool?.annotations ?? resource?.annotations);
  const copy = async () => {
    const { ok } = await copyToClipboard(entry.exposed);
    pushToast(ok ? "Copied the name" : "Could not copy the name", ok ? undefined : "destructive");
  };
  return (
    <dl className="space-y-3 text-sm">
      <Fact label="Name that agents see">
        <code className="break-all font-mono text-xs">{entry.exposed}</code>{" "}
        <TextButton onClick={() => void copy()} className="ml-2 text-xs">
          Copy
        </TextButton>
      </Fact>
      {tool?.is_aliased && (
        <Fact label="Shortened, because this full name is too long for some agents">
          <code className="break-all font-mono text-xs">{tool.full_namespaced_name}</code>
        </Fact>
      )}
      {resource && (
        <>
          <Fact label="Title">{resource.title || resource.name}</Fact>
          {resource.mime_type && <Fact label="Type">{resource.mime_type}</Fact>}
          {resource.is_template && (
            <Fact label="Address">Has parts to fill in, shown in braces</Fact>
          )}
        </>
      )}
      {tool && (
        <Fact label="Room it takes in a chat">{formatTokens(tool.estimated_tokens)} tokens</Fact>
      )}
      {known.length > 0 && <Fact label="What its server says about it">{known.join(". ")}.</Fact>}
      {other.length > 0 && <Fact label="Other hints">{other.join(", ")}</Fact>}
      {tool && (
        <Fact label="Definition of its input">
          <pre className="mt-1 max-h-80 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs">
            {JSON.stringify(tool.input_schema ?? {}, null, 2)}
          </pre>
        </Fact>
      )}
    </dl>
  );
}

function PromptArguments({ prompt }: { prompt: PromptCatalogItemDTO }) {
  const args = prompt.arguments ?? [];
  if (args.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">What it asks for</h3>
      <ul className="divide-y divide-border border-y border-border text-sm">
        {args.map((arg) => (
          <li key={arg.name} className="py-2">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <code className="font-mono text-xs font-medium">{arg.name}</code>
              {!arg.required && <Tag>optional</Tag>}
            </div>
            {arg.description && <p className="text-muted-foreground">{arg.description}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
