import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MobileBottomNav } from "./MobileBottomNav";

describe("MobileBottomNav", () => {
  it("highlights Projects on nested project routes and renders the inbox badge", () => {
    const onOpenMore = vi.fn();
    render(
      <MemoryRouter initialEntries={["/projects/demo/pipeline"]}>
        <MobileBottomNav inboxCount={4} onOpenMore={onOpenMore} />
      </MemoryRouter>
    );

    expect(screen.getByRole("link", { name: "Projects" })).toHaveClass("text-primary");
    expect(screen.getByTestId("mobile-nav-inbox-badge")).toHaveTextContent("4");

    fireEvent.click(screen.getByTestId("mobile-nav-more-btn"));
    expect(onOpenMore).toHaveBeenCalledTimes(1);
  });

  it("caps badges above 99 to 99+", () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <MobileBottomNav inboxCount={128} onOpenMore={() => {}} />
      </MemoryRouter>
    );

    expect(screen.getByTestId("mobile-nav-inbox-badge")).toHaveTextContent("99+");
  });
});
