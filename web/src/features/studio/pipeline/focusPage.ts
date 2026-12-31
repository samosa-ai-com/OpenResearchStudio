/** For a control that goes away with its own click: keeps the keyboard on this page, where it was. */
export function focusPage() {
  document.querySelector<HTMLElement>("[data-focus=page]")?.focus({ preventScroll: true });
}
