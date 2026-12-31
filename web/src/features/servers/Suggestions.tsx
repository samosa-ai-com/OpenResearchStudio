import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { factLinkClass, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { joinWords } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { McpPresetDTO } from "./queries";

const SUBJECTS = [
  { id: "all", label: "All subjects" },
  { id: "data", label: "Data" },
  { id: "biomedical", label: "Biomedical" },
  { id: "literature", label: "Literature" },
  { id: "web_code", label: "Web and code" },
];

/** "lead-researcher" to "Lead Researcher" */
function roleName(slug: string): string {
  return slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** What this one needs before it can work, in a word or two. */
function need(preset: McpPresetDTO): string | null {
  if (!preset.runtime_ready) return preset.runtime_detail;
  if (preset.requires_api_key) return "Needs an API key";
  if (preset.needs_path_config) return "Needs a file or folder";
  return null;
}

/** Servers that fit research and are not added yet. */
export function Suggestions({
  presets,
  startSubject,
  onSetUp,
}: {
  presets: McpPresetDTO[];
  startSubject: string;
  onSetUp: (preset: McpPresetDTO) => void;
}) {
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState(
    SUBJECTS.some((s) => s.id === startSubject) ? startSubject : "all"
  );
  const refresh = () => {
    for (const key of ["servers", "mcp-presets"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const addM = useMutation({
    mutationFn: (preset: McpPresetDTO) =>
      api.post<{
        server: { display_name: string };
        granted_roles: string[];
        runtime_warning: string | null;
      }>(`/api/v1/studio/mcp-presets/${preset.id}/install`, {}),
    onSuccess: (res) => {
      const roles = joinWords(res.granted_roles.map(roleName));
      pushToast(`Added ${res.server.display_name}${roles ? ` for ${roles}` : ""}`);
      if (res.runtime_warning) pushToast(res.runtime_warning, "destructive");
      refresh();
    },
    onError: (err: Error) => pushToast(`Could not add it: ${err.message}`, "destructive"),
  });
  const addBasicsM = useMutation({
    mutationFn: () => api.post("/api/v1/studio/mcp-presets/install-essentials", {}),
    onSuccess: () => {
      pushToast("Added the basics");
      refresh();
    },
    onError: (err: Error) => pushToast(`Could not add them: ${err.message}`, "destructive"),
  });

  const missing = presets.filter((preset) => !preset.installed);
  if (missing.length === 0) return null;
  const basics = missing.filter((preset) => preset.essential && preset.runtime_ready);
  const shown = missing
    .filter((preset) => subject === "all" || preset.category === subject)
    .sort((a, b) => Number(b.essential) - Number(a.essential));

  return (
    <section
      aria-labelledby="suggestions-title"
      data-testid="recommended-mcp-gallery"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="suggestions-title" className="mr-auto text-base font-semibold">
          Suggested for research
        </h2>
        {basics.length > 1 && (
          <Button
            type="button"
            size="sm"
            data-testid="install-essentials-btn"
            disabled={addBasicsM.isPending}
            onClick={() => addBasicsM.mutate()}
          >
            {addBasicsM.isPending ? "Adding..." : `Add the ${basics.length} basics`}
          </Button>
        )}
        <select
          aria-label="Subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          className={cn(selectClass, "w-40")}
        >
          {SUBJECTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">You have all of these.</p>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {shown.map((preset) => {
            const asks = preset.requires_api_key || preset.needs_path_config;
            const needs = need(preset);
            return (
              <li
                key={preset.id}
                data-testid={`mcp-preset-${preset.id}`}
                className="flex items-start gap-4 py-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {preset.docs_url ? (
                      <a
                        href={preset.docs_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Read about it (opens a new tab)"
                        className={cn(factLinkClass, "text-sm font-medium")}
                      >
                        {preset.display_name}
                      </a>
                    ) : (
                      <span className="text-sm font-medium">{preset.display_name}</span>
                    )}
                    {needs && (
                      <Tag className={preset.runtime_ready ? undefined : "text-warning"}>
                        {needs}
                      </Tag>
                    )}
                    {preset.tags.includes("experimental") && <Tag>Experimental</Tag>}
                  </div>
                  <p className="text-sm text-muted-foreground">{preset.description}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    !asks &&
                    (!preset.runtime_ready ||
                      (addM.isPending && addM.variables?.id === preset.id))
                  }
                  onClick={() => (asks ? onSetUp(preset) : addM.mutate(preset))}
                >
                  {asks
                    ? "Set up"
                    : addM.isPending && addM.variables?.id === preset.id
                      ? "Adding..."
                      : "Add"}
                  <span className="sr-only"> {preset.display_name}</span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
