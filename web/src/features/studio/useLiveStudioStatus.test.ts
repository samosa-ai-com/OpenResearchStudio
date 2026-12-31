import { describe, expect, it } from "vitest";
import {
  activeProjectState,
  formatElapsedMs,
  formatRelativeTime,
  targetHrefForActivity,
  waitingForYou,
  type LiveStudioStatusResponse,
} from "./useLiveStudioStatus";

describe("useLiveStudioStatus helpers", () => {
  it("formats relative timestamps concisely", () => {
    const now = new Date("2026-12-27T12:00:00Z").getTime();
    expect(formatRelativeTime("2026-12-27T11:59:58Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-27T11:59:30Z", now)).toBe("30s ago");
    expect(formatRelativeTime("2026-12-27T11:45:00Z", now)).toBe("15m ago");
    expect(formatRelativeTime("2026-12-27T09:00:00Z", now)).toBe("3h ago");
    expect(formatRelativeTime("", now)).toBe("");
  });

  it("formats elapsed durations in ms, seconds, and minutes", () => {
    expect(formatElapsedMs(420)).toBe("420ms");
    expect(formatElapsedMs(2340)).toBe("2.3s");
    expect(formatElapsedMs(65000)).toBe("1m 5s");
  });

  it("builds accurate deep-link targets for MCP activity items", () => {
    expect(targetHrefForActivity({ project_slug: "demo-study", target_tab: "submission" })).toBe(
      "/projects/demo-study/submission"
    );
    expect(targetHrefForActivity({ project_slug: "demo-study", target_tab: "unknown" })).toBe(
      "/projects/demo-study/files"
    );
    expect(targetHrefForActivity({ project_slug: null, target_tab: "hub" })).toBe("/hub");
    expect(targetHrefForActivity({ project_slug: null, target_tab: "logs" })).toBe("/logs");
  });
});

function liveStatus(overrides: Partial<LiveStudioStatusResponse> = {}): LiveStudioStatusResponse {
  return {
    state: "attention",
    updated_at: "2026-12-27T12:00:00Z",
    in_flight: [],
    active_agents: [],
    active_project: {
      id: "p1",
      slug: "sepsis",
      name: "Sepsis",
      current_phase: "lit_review",
      workflow_status: "active",
      suggested_tab: "files",
      pending_gates_count: 0,
    },
    ongoing_tasks: [],
    attention: {
      pending_gates: [],
      pending_gates_count: 1,
      pending_pivots_count: 1,
      pending_human_tasks_count: 1,
      open_human_requests_count: 3,
      open_paywall_count: 2,
      open_templates_count: 0,
      phase_drift_projects_count: 1,
      open_comments: 4,
      proposed_memories: 2,
      total_actionable_count: 9,
    },
    recent_activity: [],
    ...overrides,
  };
}

describe("waitingForYou", () => {
  it("splits the total the way the inbox tabs do", () => {
    const { total, items } = waitingForYou(liveStatus());
    expect(total).toBe(9);
    expect(items.reduce((n, item) => n + item.count, 0)).toBe(total);
    expect(items.map((item) => item.label)).toEqual([
      "3 requests",
      "1 gate",
      "1 study pivot",
      "1 task",
      "2 PDFs or templates",
      "1 alert",
    ]);
    expect(items[0].href).toBe("/inbox?tab=requests");
  });

  it("adds the parts up itself when the server sends no total, and is empty before loading", () => {
    const status = liveStatus();
    delete status.attention.total_actionable_count;
    expect(waitingForYou(status).total).toBe(9);
    expect(waitingForYou(undefined)).toEqual({ total: 0, items: [] });
  });
});

describe("activeProjectState", () => {
  it("does not blame the current project for work waiting in another one", () => {
    expect(activeProjectState(liveStatus())?.heading).toBe("Current project");
  });

  it("asks for a review only when the project has a gate of its own", () => {
    const status = liveStatus();
    status.active_project!.pending_gates_count = 2;
    expect(activeProjectState(status)).toEqual({
      tone: "warning",
      heading: "Needs your review",
      detail: "2 gates awaiting approval",
    });
  });
});
