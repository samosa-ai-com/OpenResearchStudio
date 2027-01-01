import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getBrowserNotificationBlockReason,
  getBrowserNotificationPref,
  isBrowserNotificationSupported,
  maybeNotifyStudioEvent,
  setBrowserNotificationPref,
} from "./browserNotifications";

describe("browserNotifications", () => {
  let instances: Array<{ title: string; options?: NotificationOptions; onclick?: (() => void) | null }>;

  beforeEach(() => {
    instances = [];
    window.localStorage.clear();
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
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

  it("fires a notification with unique entity tag for actionable events when hidden", () => {
    setBrowserNotificationPref(true);
    const sent = maybeNotifyStudioEvent({
      kind: "gate_requested",
      gate_key: "gate_2",
      title: "Protocol sign-off needed",
    });
    expect(sent).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0].title).toBe("Approval gate waiting");
    expect(instances[0].options?.body).toBe("Protocol sign-off needed");
    expect(instances[0].options?.tag).toBe("ors-gate_requested-gate_2");
  });

  it("fails closed for task_created without explicit human/joint owner and ignores noise", () => {
    setBrowserNotificationPref(true);
    expect(maybeNotifyStudioEvent({ kind: "file_uploaded" })).toBe(false);
    expect(maybeNotifyStudioEvent({ kind: "task_created", owner: "ai" })).toBe(false);
    expect(maybeNotifyStudioEvent({ kind: "task_created" })).toBe(false);
    expect(instances).toHaveLength(0);

    expect(maybeNotifyStudioEvent({ kind: "task_created", owner: "human", task_id: "t-1" })).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0].options?.tag).toBe("ors-task_created-t-1");
  });

  it("reports insecure_context cleanly when served over plain HTTP LAN", () => {
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
    expect(isBrowserNotificationSupported()).toBe(false);
    expect(getBrowserNotificationBlockReason()).toBe("insecure_context");
    setBrowserNotificationPref(true);
    expect(maybeNotifyStudioEvent({ kind: "human_request_created" })).toBe(false);
  });

  it("returns false safely if Notification constructor throws (e.g. Android Chrome)", () => {
    setBrowserNotificationPref(true);
    class ThrowingNotification {
      static permission: NotificationPermission = "granted";
      constructor() {
        throw new TypeError("Illegal constructor");
      }
    }
    vi.stubGlobal("Notification", ThrowingNotification);
    expect(maybeNotifyStudioEvent({ kind: "human_request_created", request_id: "r1" })).toBe(false);
  });
});
