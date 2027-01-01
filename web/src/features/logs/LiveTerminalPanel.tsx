import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  Maximize2,
  Pause,
  Play,
  Search,
  Terminal,
  Trash2,
} from "lucide-react";
import { sseStore, useSseEvent, type SseConnectionState } from "@/lib/sse";
import { Status } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { cn } from "@/lib/utils";
import {
  formatTimeOnly,
  normalizeClientEvent,
  normalizeHealthEvent,
  normalizePolicyEvent,
  normalizeResyncEvent,
  normalizeStderrEvent,
  type TerminalEventKind,
  type TerminalLogEntry,
  type UpstreamServerDTO,
} from "./utils";

interface LiveTerminalPanelProps {
  servers: UpstreamServerDTO[];
  className?: string;
}

const MAX_ENTRIES = 500;

function kindBadgeLabel(kind: TerminalEventKind): string {
  switch (kind) {
    case "stderr":
      return "STDERR";
    case "health":
      return "HEALTH";
    case "client":
      return "CLIENT";
    case "policy":
      return "POLICY";
    case "resync":
      return "RESYNC";
  }
}

function kindTextClass(kind: TerminalEventKind): string {
  switch (kind) {
    case "stderr":
      return "text-terminal-foreground";
    case "health":
      return "text-warning";
    case "client":
      return "text-success";
    case "policy":
      return "text-info";
    case "resync":
      return "text-danger";
  }
}

export function LiveTerminalPanel({ servers, className }: LiveTerminalPanelProps) {
  const [entries, setEntries] = useState<TerminalLogEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [searchText, setSearchText] = useState("");
  const [serverFilter, setServerFilter] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [sseState, setSseState] = useState<SseConnectionState>(() =>
    sseStore.getConnectionState()
  );

  const nextIdRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fullscreenScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return sseStore.subscribeState(setSseState);
  }, []);

  const appendEntry = (entry: TerminalLogEntry) => {
    setEntries((prev) => [...prev.slice(-(MAX_ENTRIES - 1)), entry]);
  };

  useSseEvent("server.stderr", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `stderr-${nextIdRef.current++}`;
    appendEntry(normalizeStderrEvent(event, id));
  });

  useSseEvent("server.health", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `health-${nextIdRef.current++}`;
    appendEntry(normalizeHealthEvent(event, id));
  });

  useSseEvent("client.connected", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `client-${nextIdRef.current++}`;
    appendEntry(normalizeClientEvent(event, id));
  });

  useSseEvent("policy.changed", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `policy-${nextIdRef.current++}`;
    appendEntry(normalizePolicyEvent(event, id));
  });

  useSseEvent("system.resync", (event, eventId) => {
    if (paused) return;
    const id = eventId ?? `resync-${nextIdRef.current++}`;
    appendEntry(normalizeResyncEvent(event, id));
  });

  const serverOptions = useMemo(() => {
    const slugs = new Set<string>(servers.map((s) => s.slug));
    for (const entry of entries) {
      if (entry.serverSlug) slugs.add(entry.serverSlug);
    }
    return Array.from(slugs).sort();
  }, [servers, entries]);

  const filteredEntries = useMemo(() => {
    const needle = searchText.trim().toLowerCase();
    return entries.filter((entry) => {
      if (serverFilter && entry.serverSlug !== serverFilter) {
        return false;
      }
      if (!needle) return true;
      return (
        entry.message.toLowerCase().includes(needle) ||
        (entry.serverSlug?.toLowerCase().includes(needle) ?? false) ||
        entry.kind.toLowerCase().includes(needle)
      );
    });
  }, [entries, searchText, serverFilter]);

  const lastEntryId = filteredEntries[filteredEntries.length - 1]?.id ?? null;

  useEffect(() => {
    if (!autoScroll) return;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    if (fullscreen && fullscreenScrollRef.current) {
      fullscreenScrollRef.current.scrollTop = fullscreenScrollRef.current.scrollHeight;
    }
  }, [lastEntryId, filteredEntries.length, autoScroll, fullscreen, paused]);

  const sseBadgeVariant =
    sseState === "open"
      ? "success"
      : sseState === "connecting" || sseState === "reconnecting"
        ? "warning"
        : "neutral";

  const renderFilterBar = (isFullscreen: boolean) => (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <div className="relative min-w-[160px] flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
        <input
          type="search"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Filter live stream output..."
          aria-label={isFullscreen ? "Filter fullscreen live stream output" : "Filter live stream output"}
          className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />
      </div>

      <select
        value={serverFilter}
        onChange={(e) => setServerFilter(e.target.value)}
        aria-label={isFullscreen ? "Filter fullscreen live stream by server" : "Filter live stream by server"}
        className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      >
        <option value="">All servers</option>
        {serverOptions.map((slug) => (
          <option key={slug} value={slug}>
            {slug}
          </option>
        ))}
      </select>

      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {filteredEntries.length}/{entries.length}
      </span>
    </div>
  );

  const renderStreamEntries = (targetClassName: string, mode: "inline" | "fullscreen") => (
    <div
      ref={mode === "inline" ? scrollRef : fullscreenScrollRef}
      data-testid={mode === "inline" ? "live-sse-terminal" : "live-sse-terminal-fullscreen"}
      className={targetClassName}
    >
      {filteredEntries.length === 0 ? (
        <div className="flex h-full items-center justify-center text-terminal-muted">
          {entries.length === 0
            ? "Waiting for live SSE stderr or lifecycle events…"
            : "No live events match the current stream filters."}
        </div>
      ) : (
        <ul className="space-y-1">
          {filteredEntries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-2">
              <span className="shrink-0 text-terminal-muted">
                {formatTimeOnly(entry.ts)}
              </span>
              <span className="w-14 shrink-0 font-semibold text-terminal-muted">
                [{kindBadgeLabel(entry.kind)}]
              </span>
              {entry.serverSlug && (
                <span className="shrink-0 text-info">
                  {entry.serverSlug}
                </span>
              )}
              <span className={`min-w-0 break-all ${kindTextClass(entry.kind)}`}>
                {entry.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <Card className={cn("flex min-h-0 flex-col overflow-hidden", className)}>
      <CardHeader className="shrink-0 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <CardTitle className="truncate text-sm font-semibold">
              Live Activity Stream
            </CardTitle>
            <InfoTooltip
              title="Live Activity Stream"
              content="Real-time merged stream of upstream stderr, health transitions, client handshakes, and policy updates."
            />
            <Status tone={sseBadgeVariant} className="shrink-0 text-xs">
              {sseState === "open" ? "Connected" : sseState === "connecting" ? "Connecting…" : "Reconnecting"}
            </Status>
            {paused && (
              <Status tone="warning" className="shrink-0 text-xs">
                Paused
              </Status>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant={paused ? "default" : "outline"}
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? "Resume stream" : "Pause stream"}
            >
              {paused ? (
                <>
                  <Play className="h-3 w-3" />
                  <span className="hidden xl:inline">Resume</span>
                </>
              ) : (
                <>
                  <Pause className="h-3 w-3" />
                  <span className="hidden xl:inline">Pause</span>
                </>
              )}
            </Button>

            <Button
              type="button"
              variant={autoScroll ? "secondary" : "outline"}
              size="sm"
              className="h-7 px-2 text-xs"
              aria-pressed={autoScroll}
              aria-label={`Auto-scroll: ${autoScroll ? "On" : "Off"}`}
              title={`Auto-scroll: ${autoScroll ? "On" : "Off"}`}
              onClick={() => setAutoScroll((a) => !a)}
            >
              <ArrowDownToLine className="h-3 w-3" />
              <span className="hidden 2xl:inline">Auto</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              aria-label="Clear live stream view"
              title="Clear view"
              onClick={() => setEntries([])}
              disabled={entries.length === 0}
            >
              <Trash2 className="h-3 w-3" />
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              data-testid="expand-live-terminal-btn"
              onClick={() => setFullscreen(true)}
              aria-label="Expand live terminal fullscreen"
              title="Full-Size live stream"
            >
              <Maximize2 className="h-3 w-3" />
              <span className="hidden xl:inline">Full-Size</span>
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="flex min-h-0 flex-1 flex-col gap-2 px-3.5 pb-3 pt-0">
        {renderFilterBar(false)}

        {renderStreamEntries(
          "dark ors-scroll min-h-[180px] flex-1 overflow-y-auto rounded-lg border border-border bg-terminal p-2.5 font-mono text-xs leading-relaxed text-terminal-foreground lg:min-h-0",
          "inline"
        )}
      </CardContent>

      <FullscreenModal
        open={fullscreen}
        title="Live SSE Stream (Stderr & Lifecycle)"
        onClose={() => setFullscreen(false)}
        headerExtra={
          <>
            <Status tone={sseBadgeVariant} className="font-mono">
              SSE: {sseState}
            </Status>
            {paused && <Status tone="warning">Paused</Status>}
            <Button
              type="button"
              variant={paused ? "default" : "outline"}
              size="sm"
              className="h-7 text-xs"
              onClick={() => setPaused((p) => !p)}
            >
              {paused ? "Resume" : "Pause"}
            </Button>
            <Button
              type="button"
              variant={autoScroll ? "secondary" : "outline"}
              size="sm"
              className="h-7 text-xs"
              aria-pressed={autoScroll}
              onClick={() => setAutoScroll((a) => !a)}
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              Auto-scroll: {autoScroll ? "On" : "Off"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setEntries([])}
              disabled={entries.length === 0}
            >
              Clear
            </Button>
          </>
        }
        bodyClassName="gap-3 p-4"
      >
        {renderFilterBar(true)}
        {renderStreamEntries(
          "dark ors-scroll h-full min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-terminal p-3 font-mono text-xs leading-relaxed text-terminal-foreground",
          "fullscreen"
        )}
      </FullscreenModal>
    </Card>
  );
}
