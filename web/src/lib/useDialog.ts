import { useEffect, useRef, type RefObject } from "react";

/*
 * The keyboard contract of everything that opens on top of the page:
 * focus goes in, Tab stays in, Escape closes the topmost layer only, and focus goes back to
 * whatever opened it. Not built on <dialog>: prompt previews and toasts are portalled
 * to the body, and a native modal would make them unreachable.
 */

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

interface Layer {
  element: HTMLElement;
  modal: boolean;
  escape: () => void;
}

const layers: Layer[] = [];
let unlockScroll: (() => void) | null = null;

/** True when any modal dialog layer is currently open. */
export function hasOpenModal(): boolean {
  return layers.some((layer) => layer.modal);
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.tabIndex >= 0 && (el.checkVisibility?.() ?? true) && !isPassedByTab(el, root)
  );
}

/** Tab stops only at the chosen one of a group of radio buttons. */
function isPassedByTab(el: HTMLElement, root: HTMLElement): boolean {
  if (!(el instanceof HTMLInputElement) || el.type !== "radio" || el.checked || !el.name) return false;
  return Array.from(root.querySelectorAll<HTMLInputElement>("input[type=radio]:checked")).some(
    (other) => other.name === el.name && other.form === el.form
  );
}

function handleKeyDown(event: KeyboardEvent) {
  const top = layers[layers.length - 1];
  if (!top || event.defaultPrevented || event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    top.escape();
    return;
  }
  if (event.key !== "Tab") return;
  const trap = [...layers].reverse().find((layer) => layer.modal);
  if (!trap) return;
  const items = focusables(trap.element);
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (!first || !last) {
    event.preventDefault();
    trap.element.focus();
  } else if (!trap.element.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && (active === first || active === trap.element)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/** Catches focus that leaves without a Tab we saw, such as out of an embedded page. */
function handleFocusIn(event: FocusEvent) {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (target instanceof HTMLElement && target.dataset.clipboardHelper === "true") return;
  // Anything opened from the topmost modal, such as a menu, counts as part of it.
  for (let i = layers.length - 1; i >= 0; i--) {
    const { element, modal } = layers[i];
    if (element.contains(target)) return;
    if (modal) {
      (focusables(element)[0] ?? element).focus();
      return;
    }
  }
}

function lockScroll(): () => void {
  const { style } = document.body;
  const before = { overflow: style.overflow, paddingRight: style.paddingRight };
  const scrollbar = window.innerWidth - document.documentElement.clientWidth;
  style.overflow = "hidden";
  if (scrollbar > 0) style.paddingRight = `${scrollbar}px`;
  return () => Object.assign(style, before);
}

function syncListeners() {
  window.removeEventListener("keydown", handleKeyDown);
  document.removeEventListener("focusin", handleFocusIn);
  if (layers.length > 0) {
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn);
  }
  const modal = layers.some((layer) => layer.modal);
  if (modal && !unlockScroll) unlockScroll = lockScroll();
  if (!modal && unlockScroll) {
    unlockScroll();
    unlockScroll = null;
  }
}

export interface UseDialogOptions {
  open: boolean;
  onClose: () => void;
  /** False for a panel or menu that leaves the page behind it usable. */
  modal?: boolean;
  /** Set to false when closing by accident would lose something for good. */
  closeOnEscape?: boolean;
  /** Asked before Escape closes a dialog in which something was typed. Return false to stay. */
  confirmDiscard?: () => Promise<boolean>;
}

/**
 * Put the returned ref on the element with role="dialog" (or "menu") and give it tabIndex={-1}.
 * Focus starts on the child marked data-autofocus, otherwise on the dialog itself so that its
 * name is read out first.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>({
  open,
  onClose,
  modal = true,
  closeOnEscape = true,
  confirmDiscard,
}: UseDialogOptions): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const latest = useRef({ onClose, closeOnEscape, confirmDiscard });
  useEffect(() => {
    latest.current = { onClose, closeOnEscape, confirmDiscard };
  });

  useEffect(() => {
    const element = ref.current;
    if (!open || !element) return;

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let mounted = true;
    let edited = false;
    let asking = false;
    const markEdited = (event: Event) => {
      // Typing in a panel inside this dialog, such as a search box, is not an edit of the form.
      const owner =
        event.target instanceof Element
          ? event.target.closest('[role="dialog"], [role="alertdialog"]')
          : null;
      if (!owner || owner === element) edited = true;
    };
    element.addEventListener("input", markEdited);

    const layer: Layer = {
      element,
      modal,
      escape: () => {
        const { onClose: close, closeOnEscape: allowed, confirmDiscard: confirm } = latest.current;
        if (!allowed || asking) return;
        if (!confirm || !edited) {
          close();
          return;
        }
        asking = true;
        void confirm()
          .then((discard) => {
            if (mounted && discard) latest.current.onClose();
          })
          .catch(() => {})
          .finally(() => {
            asking = false;
          });
      },
    };
    layers.push(layer);
    syncListeners();
    if (!element.contains(document.activeElement)) {
      (element.querySelector<HTMLElement>("[data-autofocus]:not([disabled])") ?? element).focus({
        preventScroll: true,
      });
    }

    return () => {
      mounted = false;
      element.removeEventListener("input", markEdited);
      const wasTop = layers[layers.length - 1] === layer;
      layers.splice(layers.indexOf(layer), 1);
      syncListeners();
      // Leave focus alone if the person has already moved on, for example by clicking elsewhere.
      const active = document.activeElement;
      const movedOn = active && active !== document.body && !element.contains(active);
      if (!wasTop || movedOn) return;
      const target = opener?.isConnected ? opener : document.getElementById("main");
      target?.focus({ preventScroll: true });
    };
  }, [open, modal]);

  return ref;
}
