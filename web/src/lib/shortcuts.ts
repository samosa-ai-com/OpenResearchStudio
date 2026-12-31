/**
 * Cross-platform keyboard shortcut helpers (Linux/Windows use Ctrl, macOS uses ⌘).
 */

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaDataPlatform = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData?.platform;
  const plat = uaDataPlatform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(plat);
}

export function modKeySymbol(mac: boolean = isMacPlatform()): string {
  return mac ? "⌘" : "Ctrl+";
}

export function formatShortcut(
  key: string,
  opts?: { shift?: boolean; alt?: boolean; mac?: boolean },
): string {
  const mac = opts?.mac ?? isMacPlatform();
  const k = key.length === 1 ? key.toUpperCase() : key;
  if (mac) {
    return `${opts?.alt ? "⌥" : ""}${opts?.shift ? "⇧" : ""}⌘${k}`;
  }
  const parts = ["Ctrl"];
  if (opts?.shift) parts.push("Shift");
  if (opts?.alt) parts.push("Alt");
  parts.push(k);
  return parts.join("+");
}

export function isPrimaryModEvent(
  e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  mac: boolean = isMacPlatform(),
): boolean {
  if (e.shiftKey || e.altKey) return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
