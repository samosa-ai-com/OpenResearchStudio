/**
 * Pointer-device helpers used to keep native touch text selection working
 * without regressing desktop right-click context menus.
 */

export function isCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Determine whether a `contextmenu` event originated from a touch or pen
 * long-press (as opposed to a mouse right-click).
 *
 * When the browser provides `pointerType` (PointerEvent), we trust it so a
 * mouse right-click on a touch laptop still opens custom context menus.
 * Otherwise we fall back to `isCoarsePointer()`.
 */
export function isTouchContextMenuEvent(e?: { nativeEvent?: Event }): boolean {
  const ptrType = (
    e?.nativeEvent as (Event & { pointerType?: string }) | undefined
  )?.pointerType;
  if (typeof ptrType === "string" && ptrType.length > 0) {
    return ptrType === "touch" || ptrType === "pen";
  }
  return isCoarsePointer();
}

/**
 * True when selection-comment affordances should dock at the bottom of the
 * viewport to avoid colliding with native OS Copy/Share callout bubbles.
 */
export function isMobileSelectionLayout(): boolean {
  return isCoarsePointer() || (typeof window !== "undefined" && window.innerWidth < 768);
}
