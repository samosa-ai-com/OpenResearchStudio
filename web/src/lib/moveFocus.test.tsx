import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { moveAndSelect } from "./moveFocus";

function Tabs({
  role = "tablist",
  orientation,
}: {
  role?: "tablist" | "radiogroup";
  orientation?: "horizontal" | "vertical";
}) {
  const [active, setActive] = useState("One");
  return (
    <div role={role} aria-orientation={orientation} onKeyDown={moveAndSelect}>
      {["One", "Two", "Three"].map((name) => (
        <button
          key={name}
          role={role === "tablist" ? "tab" : "radio"}
          aria-selected={active === name}
          tabIndex={active === name ? 0 : -1}
          onClick={() => setActive(name)}
        >
          {name}
        </button>
      ))}
      <button>Help</button>
    </div>
  );
}

const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const selected = () => document.querySelector('[aria-selected="true"]')?.textContent;

describe("moveAndSelect", () => {
  it("moves along a row of tabs, wraps, and picks the one it lands on", () => {
    render(<Tabs />);
    screen.getByText("One").focus();
    press("ArrowRight");
    expect(selected()).toBe("Two");
    expect(document.activeElement).toBe(screen.getByText("Two"));
    press("End");
    expect(selected()).toBe("Three");
    press("ArrowRight");
    expect(selected()).toBe("One");
    press("ArrowLeft");
    expect(selected()).toBe("Three");
  });

  it("leaves up and down to the page for tabs, but not for choices", () => {
    const { unmount } = render(<Tabs />);
    screen.getByText("One").focus();
    press("ArrowDown");
    expect(selected()).toBe("One");
    unmount();
    render(<Tabs role="radiogroup" />);
    screen.getByText("One").focus();
    press("ArrowDown");
    expect(selected()).toBe("Two");
  });

  it("moves vertically for vertical tablists", () => {
    render(<Tabs orientation="vertical" />);
    screen.getByText("One").focus();
    press("ArrowDown");
    expect(selected()).toBe("Two");
    press("ArrowUp");
    expect(selected()).toBe("One");
    press("ArrowRight");
    expect(selected()).toBe("One");
  });

  it("ignores keys pressed on other controls in the row", () => {
    render(<Tabs />);
    screen.getByText("Help").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(screen.getByText("Help"));
    expect(selected()).toBe("One");
  });
});
