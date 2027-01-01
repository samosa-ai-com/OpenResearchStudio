import { useCallback, useEffect, useRef, useState } from "react";
import { sseStore, type SseTopic } from "@/lib/sse";
import { cn } from "@/lib/utils";

const ALL_ACTIVITY_TOPICS: SseTopic[] = [
  "server.health",
  "server.stderr",
  "client.connected",
  "audit.entry",
  "policy.changed",
  "studio.changed",
  "system.resync",
];

const BURST_DURATION_MS = 1800;

export interface ActivityPulseLineProps {
  enabled: boolean;
  isRunning: boolean;
  inboxCount: number;
  className?: string;
}

/**
 * Zero-space 2px colorful snake-like living activity thread anchored to the
 * bottom edge of the top header bar. Reacts to live SSE events, notification
 * increments, and active agent work without taking any layout height.
 */
export function ActivityPulseLine({
  enabled,
  isRunning,
  inboxCount,
  className,
}: ActivityPulseLineProps) {
  const [burstSeq, setBurstSeq] = useState(0);
  const [bursting, setBursting] = useState(false);
  const timerRef = useRef<number | null>(null);
  const prevInboxRef = useRef<number>(inboxCount);

  const triggerBurst = useCallback(() => {
    setBurstSeq((s) => s + 1);
    setBursting(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setBursting(false);
      timerRef.current = null;
    }, BURST_DURATION_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const unsubs = ALL_ACTIVITY_TOPICS.map((topic) =>
      sseStore.subscribe(topic, triggerBurst)
    );
    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [enabled, triggerBurst]);

  useEffect(() => {
    if (enabled && inboxCount > prevInboxRef.current) {
      triggerBurst();
    }
    prevInboxRef.current = inboxCount;
  }, [enabled, inboxCount, triggerBurst]);

  if (!enabled) return null;

  const state = bursting ? "burst" : isRunning ? "running" : "idle";

  return (
    <div
      aria-hidden="true"
      data-testid="activity-pulse-line"
      data-state={state}
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden",
        className
      )}
    >
      {state === "burst" ? (
        <span
          key={burstSeq}
          className="ors-activity-comet-burst block h-full w-1/2 rounded-full"
        />
      ) : state === "running" ? (
        <span className="ors-activity-comet-running block h-full w-1/2 rounded-full" />
      ) : (
        <span className="ors-activity-comet-idle block h-full w-2/5 rounded-full" />
      )}
    </div>
  );
}
