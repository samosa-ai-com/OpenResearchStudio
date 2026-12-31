import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { joinWords, plural } from "@/lib/labels";
import type { LocalScanResponse, LocalScanSource } from "./types";

/** Looks for the settings of other apps, only when asked, and lists the ones it found. */
export function FindApps({
  busyWith,
  onPick,
}: {
  busyWith: string | null;
  onPick: (source: LocalScanSource) => void;
}) {
  const lookM = useMutation({
    mutationFn: () => api.get<LocalScanResponse>("/api/v1/importers/local-scan"),
  });
  const sources = lookM.data?.sources ?? [];
  const found = sources.filter((source) => source.exists);
  const missing = [
    ...new Set(sources.filter((source) => !source.exists).map((source) => source.display_name)),
  ];

  return (
    <section aria-labelledby="find-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="find-title" className="text-base font-semibold">
            From an app on this computer
          </h2>
          <p className="text-sm text-muted-foreground">
            Such as Claude, Cursor, VS Code or Codex. Their settings are only read.
          </p>
        </div>
        <Button
          type="button"
          variant={lookM.data ? "outline" : "default"}
          disabled={lookM.isPending}
          onClick={() => lookM.mutate()}
        >
          {lookM.isPending ? "Looking..." : lookM.data ? "Look again" : "Look for apps"}
        </Button>
      </div>

      {lookM.isError && (
        <p role="alert" className="text-sm text-danger">
          Could not look for apps. {lookM.error.message}
        </p>
      )}
      {found.length > 0 && (
        <ul className="divide-y divide-border border-y border-border">
          {found.map((source) => {
            const usable = source.readable && !source.error;
            return (
              <li key={source.source_id} className="flex items-center gap-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="text-sm font-medium">{source.display_name}</span>
                    {usable && (
                      <span className="text-xs text-muted-foreground">
                        {source.server_count > 0 ? plural(source.server_count, "server") : "No servers"}
                      </span>
                    )}
                  </div>
                  {!usable && (
                    <p className="text-sm text-danger">
                      {source.error || "The studio may not read this file."}
                    </p>
                  )}
                  <p className="break-all font-mono text-xs text-muted-foreground">{source.path}</p>
                </div>
                {usable && source.server_count > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyWith !== null}
                    onClick={() => onPick(source)}
                  >
                    {busyWith === source.source_id ? "Reading..." : "Choose servers"}
                    <span className="sr-only"> from {source.display_name}</span>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {lookM.data && missing.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {found.length > 0 ? "Not found" : "Found nothing. Looked for"}: {joinWords(missing)}
        </p>
      )}
    </section>
  );
}
