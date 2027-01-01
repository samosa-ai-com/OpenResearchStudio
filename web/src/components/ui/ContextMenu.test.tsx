import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextMenu } from "./ContextMenu";

describe("ContextMenu", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders portal menu items, invokes onSelect, closes on Escape, and navigates with arrows", () => {
    const onClose = vi.fn();
    const onFirst = vi.fn();
    const onSecond = vi.fn();

    render(
      <ContextMenu
        open
        x={120}
        y={80}
        ariaLabel="Tab actions"
        onClose={onClose}
        items={[
          { id: "a", label: "Close", onSelect: onFirst },
          { id: "b", label: "Disabled", disabled: true, onSelect: vi.fn() },
          { type: "separator", id: "sep" },
          { id: "c", label: "Close Others", onSelect: onSecond },
        ]}
      />
    );

    const menu = screen.getByRole("menu", { name: "Tab actions" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Close" }));
    // ArrowDown skips disabled item
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Close Others" }));

    fireEvent.click(screen.getByRole("menuitem", { name: "Close Others" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(onFirst).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
