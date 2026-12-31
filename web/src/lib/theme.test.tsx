import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = document.documentElement;

// The theme is read once per page load, so each test loads a fresh copy of the module.
async function loadPage() {
  vi.resetModules();
  const { useTheme } = await import("./theme");
  const { AppearanceSection } = await import("@/features/settings/AppearanceSection");
  function HeaderButton() {
    const { theme, toggleTheme } = useTheme();
    return <button onClick={toggleTheme}>header: {theme}</button>;
  }
  render(
    <>
      <HeaderButton />
      <AppearanceSection />
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });

describe("theme and dark palette", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("ors-theme", "dark");
    root.className = "";
    delete root.dataset.darkPalette;
  });
  afterEach(cleanup);

  it("starts dark mode in Graphite and lists it first", async () => {
    await loadPage();
    expect(root).toHaveClass("dark");
    expect(root.dataset.darkPalette).toBe("graphite");
    const options = screen
      .getByRole("group", { name: "Dark colors" })
      .querySelectorAll("button");
    expect([...options].map((o) => o.textContent)).toEqual(["Graphite (default)", "Slate"]);
    expect(button("Graphite (default)")).toHaveAttribute("aria-pressed", "true");
  });

  it("applies Slate and keeps it on the next load", async () => {
    await loadPage();
    fireEvent.click(button("Slate"));
    expect(root.dataset.darkPalette).toBe("slate");

    cleanup();
    delete root.dataset.darkPalette;
    await loadPage();
    expect(root.dataset.darkPalette).toBe("slate");
    expect(button("Slate")).toHaveAttribute("aria-pressed", "true");
  });

  it("falls back to Graphite when the saved palette is unknown", async () => {
    localStorage.setItem("ors-dark-palette", "neon");
    await loadPage();
    expect(root.dataset.darkPalette).toBe("graphite");
  });

  it("keeps the header button and the settings page in step", async () => {
    await loadPage();
    fireEvent.click(button("header: dark"));
    expect(button("Light")).toHaveAttribute("aria-pressed", "true");
    expect(root).not.toHaveClass("dark");

    fireEvent.click(button("Dark"));
    expect(button("header: dark")).toBeInTheDocument();
    expect(root).toHaveClass("dark");
  });
});
