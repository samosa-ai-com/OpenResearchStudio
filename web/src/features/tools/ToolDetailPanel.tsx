import { useState } from "react";
import { AlertTriangle, Lock } from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ToolRunner } from "./ToolRunner";
import type { SelectedCatalogItem } from "./types";
import {
  formatTokens,
  getAnnotationBadges,
  isToolOver64,
  parseSchemaFields,
} from "./utils";

interface ToolDetailPanelProps {
  selected: SelectedCatalogItem | null;
  previewAgentId: string | null;
}

export function ToolDetailPanel({
  selected,
  previewAgentId,
}: ToolDetailPanelProps) {
  const [rawSchemaOpen, setRawSchemaOpen] = useState(false);

  if (!selected) {
    return (
      <Card className="h-fit">
        <CardContent className="flex min-h-[260px] items-center justify-center p-6 text-center text-sm text-muted-foreground">
          Select a tool, resource, or prompt from the catalog to inspect its
          schema and run it.
        </CardContent>
      </Card>
    );
  }

  if (selected.kind === "tool") {
    const tool = selected.item;
    const isBuiltinStudio =
      tool.server_id === "__builtin_studio__" || tool.server_slug === "studio";
    const over64 = isToolOver64(tool);
    const annotationBadges = getAnnotationBadges(tool.annotations);
    const schemaFields = parseSchemaFields(tool.input_schema);

    return (
      <Card className="h-fit">
        <CardHeader className="space-y-2 border-b border-border pb-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <CardTitle className="break-all font-mono text-base">
                {tool.exposed_name}
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  Server:{" "}
                  <span className="font-medium text-foreground">
                    {tool.server_display_name}
                  </span>
                </span>
                <span>·</span>
                <span>
                  Original:{" "}
                  <code className="font-mono text-foreground">
                    {tool.original_name}
                  </code>
                </span>
                <span>·</span>
                <span className="font-mono">
                  {formatTokens(tool.estimated_tokens)} tokens
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isBuiltinStudio && <Tag>Built-in</Tag>}
            {over64 && (
              <Status tone="warning">
                <AlertTriangle className="h-3 w-3" />
                &gt;64-char exposed name aliased
              </Status>
            )}
            {annotationBadges.map((b) => (
              <Status key={b.key} tone={b.variant}>
                {b.label}
              </Status>
            ))}
            {tool.preview && (
              <Status tone={tool.preview.visible ? "success" : "neutral"}>
                {tool.preview.locked_by_machine_ceiling && (
                  <Lock className="h-3 w-3" />
                )}
                {tool.preview.visible ? "Visible to agent" : "Hidden from agent"}
              </Status>
            )}
          </div>

          {isBuiltinStudio &&
            (tool.preview?.reason === "role_allowlist" ||
              tool.preview?.reason === "role_restricted") && (
              <p className="rounded border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                Access to built-in Studio tools is controlled by the agent role allowlist (
                {tool.preview.reason === "role_allowlist" ? "allowed for this role" : "restricted for this role"}).
              </p>
            )}

          {over64 && (
            <p className="rounded border border-warning-fill/30 bg-warning-fill/10 px-2.5 py-1.5 font-mono text-xs text-status-degraded">
              Full namespaced name ({tool.full_namespaced_name.length} chars):{" "}
              {tool.full_namespaced_name}
            </p>
          )}

          {tool.description && (
            <p className="text-sm text-muted-foreground">{tool.description}</p>
          )}
        </CardHeader>

        <CardContent className="space-y-4 pt-4">
          <ToolRunner tool={tool} previewAgentId={previewAgentId} />

          <div className="rounded-lg border border-border bg-muted/15">
            <button
              type="button"
              data-testid="toggle-raw-schema-btn"
              aria-expanded={rawSchemaOpen}
              onClick={() => setRawSchemaOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>
                {rawSchemaOpen ? "▾" : "▸"} View raw JSON schema ({schemaFields.length}{" "}
                {schemaFields.length === 1 ? "property" : "properties"})
              </span>
            </button>
            {rawSchemaOpen && (
              <pre className="max-h-56 overflow-auto border-t border-border bg-muted/40 p-3 font-mono text-xs text-foreground">
                {JSON.stringify(tool.input_schema ?? {}, null, 2)}
              </pre>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  if (selected.kind === "resource") {
    const res = selected.item;
    const annotationBadges = getAnnotationBadges(res.annotations);
    return (
      <Card className="h-fit">
        <CardHeader className="space-y-2 border-b border-border pb-4">
          <CardTitle className="break-all font-mono text-base">
            {res.exposed_uri}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Server: {res.server_display_name}</span>
            <span>·</span>
            <span>
              Original:{" "}
              <code className="font-mono text-foreground">
                {res.original_uri}
              </code>
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {res.is_template && <Tag>URI Template</Tag>}
            {res.mime_type && (
              <Tag>{res.mime_type}</Tag>
            )}
            {annotationBadges.map((b) => (
              <Status key={b.key} tone={b.variant}>
                {b.label}
              </Status>
            ))}
          </div>
          {res.description && (
            <p className="text-sm text-muted-foreground">{res.description}</p>
          )}
        </CardHeader>
        <CardContent className="pt-4 text-xs text-muted-foreground">
          <div className="space-y-1">
            <div>
              <span className="font-medium text-foreground">Name:</span>{" "}
              {res.name}
            </div>
            {res.title && (
              <div>
                <span className="font-medium text-foreground">Title:</span>{" "}
                {res.title}
              </div>
            )}
            {res.preview && (
              <div>
                <span className="font-medium text-foreground">
                  Agent visibility:
                </span>{" "}
                {res.preview.visible ? "Visible" : "Hidden"} ({res.preview.reason})
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  const prompt = selected.item;
  return (
    <Card className="h-fit">
      <CardHeader className="space-y-2 border-b border-border pb-4">
        <CardTitle className="break-all font-mono text-base">
          {prompt.exposed_name}
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Server: {prompt.server_display_name}</span>
          <span>·</span>
          <span>
            Original:{" "}
            <code className="font-mono text-foreground">
              {prompt.original_name}
            </code>
          </span>
        </div>
        {prompt.description && (
          <p className="text-sm text-muted-foreground">{prompt.description}</p>
        )}
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <h3 className="text-sm font-semibold text-foreground">Arguments</h3>
        {!prompt.arguments || prompt.arguments.length === 0 ? (
          <p className="text-xs text-muted-foreground">No arguments defined.</p>
        ) : (
          <div className="divide-y divide-border rounded-md border border-border">
            {prompt.arguments.map((arg) => (
              <div key={arg.name} className="space-y-0.5 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-medium text-foreground">
                    {arg.name}
                  </span>
                  {arg.required && (
                    <Tag>
                      required
                    </Tag>
                  )}
                </div>
                {arg.description && (
                  <p className="text-xs text-muted-foreground">
                    {arg.description}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
