import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { SearchBox } from "@/components/ui/listParts";
import { Status } from "@/components/ui/status";
import { selectClass } from "@/features/studio/pipeline/Field";
import { useSseConnectionState, useSseEvent } from "@/lib/sse";
import { cn } from "@/lib/utils";
import {
  formatTimeOnly,
  liveKindLabel,
  liveKindTextClass,
  normalizeClientEvent,
  normalizeHealthEvent,
  normalizePolicyEvent,
  normalizeResyncEvent,
  normalizeStderrEvent,
  type TerminalLogEntry,
} from "./utils";

const MAX_ENTRIES = 500;
const EMPTY_TEXT = "Nothing yet. Lines appear here as servers print them.";

function Lines({
  entries,
  emptyText,
  testId,
  className,
  scrollRef,
}: {
  entries: TerminalLogEntry[];
  emptyText: string;
  testId: string;
  className: string;
  scrollRef?: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={scrollRef} data-testid={testId} className={className}>
      {entries.length === 0 ? (
        <p className="text-terminal-muted">{emptyText}</p>
      ) : (
        <ul className="space-y-1">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-2">
              <span className="shrink-0 text-terminal-muted">
                {formatTimeOnly(entry.ts)}
              </span>
              <span className="shrink-0 text-terminal-muted">
                [{liveKindLabel(entry.kind)}]
              </span>
              {entry.serverSlug && (
                <span className="shrink-0 text-info">{entry.serverSlug}</span>
              )}
              <span
                className={cn(
                  "min-w-0 break-all",
                  liveKindTextClass(entry.kind)
                )}
              >
                {entry.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LiveOutput() {
  const [entries, setEntries] = useState<TerminalLogEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [searchText, setSearchText] = useState("");
  const [serverFilter, setServerFilter] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const sseState = useSseConnectionState();

  const nextIdRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fullscreenScrollRef = useRef<HTMLDivElement | null>(null);

  useSseEvent("server.stderr", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `stderr-${nextIdRef.current++}`;
    setEntries((prev) => [...prev.slice(-(MAX_ENTRIES - 1)), normalizeStderrEvent(event, id)]);
  });

  useSseEvent("server.health", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `health-${nextIdRef.current++}`;
    setEntries((prev) => [...prev.slice(-(MAX_ENTRIES - 1)), normalizeHealthEvent(event, id)]);
  });

  useSseEvent("client.connected", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `client-${nextIdRef.current++}`;
    setEntries((prev) => [...prev.slice(-(MAX_ENTRIES - 1)), normalizeClientEvent(event, id)]);
  });

  useSseEvent("policy.changed", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `policy-${nextIdRef.current++}`;
    setEntries((prev) => [...prev.slice(-(MAX_ENTRIES - 1)), normalizePolicyEvent(event, id)]);
  });

  useSseEvent("system.resync", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `resync-${nextIdRef.current++}`;
    setEntries((prev) => [...prev.slice(-(MAX_ENTRIES - 1)), normalizeResyncEvent(event, id)]);
  });

  const serverSlugs = useMemo(() => {
    const slugs = new Set<string>();
    for (const entry of entries) {
      if (entry.serverSlug) slugs.add(entry.serverSlug);
    }
    return Array.from(slugs).sort();
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const needle = searchText.trim().toLowerCase();
    return entries.filter((entry) => {
      if (serverFilter && entry.serverSlug !== serverFilter) return false;
      if (!needle) return true;
      return (
        entry.message.toLowerCase().includes(needle) ||
        (entry.serverSlug?.toLowerCase().includes(needle) ?? false) ||
        liveKindLabel(entry.kind).includes(needle)
      );
    });
  }, [entries, searchText, serverFilter]);

  useEffect(() => {
    if (!autoScroll) return;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    if (fullscreen && fullscreenScrollRef.current) {
      fullscreenScrollRef.current.scrollTop = fullscreenScrollRef.current.scrollHeight;
    }
  }, [filteredEntries.length, autoScroll, fullscreen]);

  const notConnected =
    sseState === "reconnecting" || sseState === "closed";

  const hasLines = entries.length > 0;
  const emptyText = hasLines ? "No line matches." : EMPTY_TEXT;

  const statusRow = (notConnected || paused) && (
    <div className="flex flex-wrap items-center gap-3">
      {notConnected && (
        <Status tone="warning">Not connected, trying again</Status>
      )}
      {paused && <Status tone="warning">Paused</Status>}
    </div>
  );

  return (
    <section aria-label="Live output" className="space-y-3">
      <Fold title="Live output" hint="what servers print, as it happens">
        <div className="space-y-3">
          {(hasLines || paused) && (
            <div className="flex flex-wrap items-center gap-2">
              <SearchBox
                value={searchText}
                onChange={setSearchText}
                label="Search the output"
              />
              {serverSlugs.length > 1 && (
                <select
                  aria-label="Server of the output"
                  value={serverFilter}
                  onChange={(event) => setServerFilter(event.target.value)}
                  className={cn(selectClass, "w-auto")}
                >
                  <option value="">All servers</option>
                  {serverSlugs.map((slug) => (
                    <option key={slug} value={slug}>
                      {slug}
                    </option>
                  ))}
                </select>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={autoScroll}
                  onChange={(event) => setAutoScroll(event.target.checked)}
                />
                Follow new lines
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPaused((value) => !value)}
              >
                {paused ? "Go on" : "Pause"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setEntries([]);
                  setServerFilter("");
                  setSearchText("");
                }}
              >
                Clear
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setFullscreen(true)}
              >
                Full screen
              </Button>
            </div>
          )}

          {statusRow}

          <Lines
            entries={filteredEntries}
            emptyText={emptyText}
            testId="live-sse-terminal"
            scrollRef={scrollRef}
            className="dark min-h-24 max-h-[65vh] resize-y overflow-y-auto rounded-lg border border-border bg-terminal p-3 font-mono text-xs leading-relaxed text-terminal-foreground"
          />
        </div>
      </Fold>

      <FullscreenModal
        open={fullscreen}
        title="Live output"
        onClose={() => setFullscreen(false)}
        headerExtra={
          <>
            {notConnected && (
              <Status tone="warning">Not connected, trying again</Status>
            )}
            {paused && <Status tone="warning">Paused</Status>}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7"
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? "Go on" : "Pause"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7"
              onClick={() => {
                setEntries([]);
                setServerFilter("");
                setSearchText("");
              }}
            >
              Clear
            </Button>
          </>
        }
        bodyClassName="bg-terminal p-4"
      >
        <Lines
          entries={filteredEntries}
          emptyText={emptyText}
          testId="live-sse-terminal-fullscreen"
          scrollRef={fullscreenScrollRef}
          className="dark h-full flex-1 overflow-y-auto font-mono text-xs leading-relaxed text-terminal-foreground"
        />
      </FullscreenModal>
    </section>
  );
}
