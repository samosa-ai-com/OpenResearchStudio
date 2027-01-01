const STORAGE_KEY = "ors.notifications.enabled";

const NOTIFIABLE_KINDS = new Set([
  "gate_decided",
  "gate_requested",
  "pivot_proposed",
  "task_created",
  "human_request_created",
  "autonomy_updated",
]);

export function isBrowserNotificationSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    window.isSecureContext !== false
  );
}

export function getBrowserNotificationPermission(): NotificationPermission | "unsupported" {
  if (!isBrowserNotificationSupported()) return "unsupported";
  try {
    return Notification.permission;
  } catch {
    return "unsupported";
  }
}

export function getBrowserNotificationBlockReason():
  | "insecure_context"
  | "unsupported"
  | "denied"
  | null {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  if (window.isSecureContext === false) {
    return "insecure_context";
  }
  const perm = getBrowserNotificationPermission();
  if (perm === "unsupported") return "unsupported";
  if (perm === "denied") return "denied";
  return null;
}

export function getBrowserNotificationPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setBrowserNotificationPref(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
  } catch {
    /* ignore storage errors */
  }
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!isBrowserNotificationSupported()) return "unsupported";
  const current = getBrowserNotificationPermission();
  if (current === "granted" || current === "denied" || current === "unsupported") {
    return current;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return getBrowserNotificationPermission();
  }
}

function truncateHint(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.length > 60 ? `${trimmed.slice(0, 59)}…` : trimmed;
}

function describeEvent(payload: Record<string, unknown>): { title: string; body: string; path: string } | null {
  const kind = typeof payload.kind === "string" ? payload.kind : "";
  if (!NOTIFIABLE_KINDS.has(kind)) return null;

  const projectSlug = typeof payload.project_slug === "string" ? payload.project_slug : "";
  const safeHint = truncateHint(payload.title);

  switch (kind) {
    case "gate_requested":
      return {
        title: "Approval gate waiting",
        body: safeHint || (projectSlug ? `Review needed in ${projectSlug}` : "A research gate needs your sign-off."),
        path: projectSlug ? `/projects/${encodeURIComponent(projectSlug)}/pipeline` : "/inbox",
      };
    case "gate_decided":
      return {
        title: "Gate decision recorded",
        body: safeHint || (projectSlug ? `Updated gate in ${projectSlug}` : "A project gate status changed."),
        path: projectSlug ? `/projects/${encodeURIComponent(projectSlug)}/pipeline` : "/",
      };
    case "pivot_proposed":
      return {
        title: "Study pivot proposed",
        body: safeHint || "Review options in Action Inbox.",
        path: "/inbox",
      };
    case "human_request_created":
      return {
        title: "Agent needs your input",
        body: safeHint || "A new task is waiting in Action Inbox.",
        path: "/inbox",
      };
    case "task_created":
      if (payload.owner !== "human" && payload.owner !== "joint") return null;
      return {
        title: "New action item",
        body: safeHint || "A task was added to Action Inbox.",
        path: "/inbox",
      };
    case "autonomy_updated":
      return {
        title: "Autonomy settings updated",
        body: projectSlug ? `Check ${projectSlug} in Pipeline & Gates.` : "Project delegation policy changed.",
        path: projectSlug ? `/projects/${encodeURIComponent(projectSlug)}/pipeline` : "/",
      };
    default:
      return null;
  }
}

export function maybeNotifyStudioEvent(
  payload: Record<string, unknown>,
  onNavigate?: (path: string) => void
): boolean {
  if (!isBrowserNotificationSupported()) return false;
  if (!getBrowserNotificationPref()) return false;
  if (getBrowserNotificationPermission() !== "granted") return false;
  if (typeof document !== "undefined" && !document.hidden) return false;

  const info = describeEvent(payload);
  if (!info) return false;

  const kind = typeof payload.kind === "string" ? payload.kind : "event";
  const entityId =
    payload.request_id ??
    payload.gate_key ??
    payload.revision_id ??
    payload.task_id ??
    payload.project_id;
  const tag = entityId != null && String(entityId).length > 0 ? `ors-${kind}-${String(entityId)}` : `ors-${kind}`;

  try {
    const notification = new Notification(info.title, {
      body: info.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag,
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        /* ignore */
      }
      if (onNavigate) onNavigate(info.path);
      else window.location.assign(info.path);
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}
