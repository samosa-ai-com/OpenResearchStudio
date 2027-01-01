import type { KeyboardEvent } from "react";

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * Arrow keys, Home and End inside a menu, list or row of tabs, which together are one Tab stop.
 * Returns true when the key was used. With `wrap`, going past the end starts over.
 */
export function moveFocus(
  event: KeyboardEvent,
  container: Element | null,
  selector: string,
  {
    axis = "vertical",
    wrap = false,
  }: { axis?: "vertical" | "horizontal" | "both"; wrap?: boolean } = {}
): boolean {
  if (!container || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const { key } = event;
  const step = STEP[key];
  if (step !== undefined) {
    const vertical = key === "ArrowDown" || key === "ArrowUp";
    if (axis !== "both" && vertical !== (axis === "vertical")) return false;
  } else if (key !== "Home" && key !== "End") {
    return false;
  }
  const items = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (item) => !item.matches(":disabled")
  );
  if (items.length === 0) return false;
  const current = items.findIndex((item) => item.contains(document.activeElement));
  let next: number;
  if (key === "Home") next = 0;
  else if (key === "End") next = items.length - 1;
  else if (current < 0) next = step === 1 ? 0 : items.length - 1;
  else next = current + (step ?? 0);
  if (wrap) next = (next + items.length) % items.length;
  next = Math.min(Math.max(next, 0), items.length - 1);
  event.preventDefault();
  items[next].focus();
  return true;
}

/** For role="tablist" and role="radiogroup": the arrow keys move to the next choice and pick it. */
export function moveAndSelect(event: KeyboardEvent<HTMLElement>) {
  const { target, currentTarget } = event;
  // Other controls inside the group keep their own keys.
  if (!(target instanceof Element) || !target.matches('[role="tab"], [role="radio"]')) return;
  const axis =
    currentTarget.getAttribute("role") === "radiogroup"
      ? "both"
      : currentTarget.getAttribute("aria-orientation") === "vertical"
        ? "vertical"
        : "horizontal";
  const before = document.activeElement;
  const moved = moveFocus(event, currentTarget, '[role="tab"], [role="radio"]', { axis, wrap: true });
  if (moved && document.activeElement !== before) (document.activeElement as HTMLElement).click();
}
