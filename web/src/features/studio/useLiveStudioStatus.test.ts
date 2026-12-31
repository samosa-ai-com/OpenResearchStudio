import { describe, expect, it } from "vitest";
import {
  formatElapsedMs,
  formatRelativeTime,
  targetHrefForActivity,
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
