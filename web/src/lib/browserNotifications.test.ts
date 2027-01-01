import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getBrowserNotificationPref,
  maybeNotifyStudioEvent,
  setBrowserNotificationPref,
} from "./browserNotifications";

describe("browserNotifications", () => {
  let instances: Array<{ title: string; options?: NotificationOptions; onclick?: (() => void) | null }>;

  beforeEach(() => {
    instances = [];
    window.localStorage.clear();
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    class MockNotification {
      static permission: NotificationPermission = "granted";
      static requestPermission = vi.fn(async () => "granted" as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options?: NotificationOptions) {
        instances.push({ title, options, onclick: null });
      }
    }
    vi.stubGlobal("Notification", MockNotification);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists the opt-in preference", () => {
    expect(getBrowserNotificationPref()).toBe(false);
    setBrowserNotificationPref(true);
    expect(getBrowserNotificationPref()).toBe(true);
  });

  it("does not notify when disabled or when tab is visible", () => {
    expect(maybeNotifyStudioEvent({ kind: "pivot_proposed", title: "Pivot" })).toBe(false);
    expect(instances).toHaveLength(0);

    setBrowserNotificationPref(true);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    expect(maybeNotifyStudioEvent({ kind: "pivot_proposed", title: "Pivot" })).toBe(false);
    expect(instances).toHaveLength(0);
  });

  it("fires a notification for actionable events when enabled and tab is hidden", () => {
    setBrowserNotificationPref(true);
    const sent = maybeNotifyStudioEvent({
      kind: "human_request_created",
      title: "Download PhysioNet dataset",
    });
    expect(sent).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0].title).toBe("Agent needs your input");
    expect(instances[0].options?.body).toBe("Download PhysioNet dataset");
  });

  it("ignores non-actionable noise events", () => {
    setBrowserNotificationPref(true);
    expect(maybeNotifyStudioEvent({ kind: "file_uploaded" })).toBe(false);
    expect(maybeNotifyStudioEvent({ kind: "task_created", owner: "ai" })).toBe(false);
    expect(instances).toHaveLength(0);
  });
});
