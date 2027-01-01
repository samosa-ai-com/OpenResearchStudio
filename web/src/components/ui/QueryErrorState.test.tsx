import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryErrorState } from "./QueryErrorState";

describe("QueryErrorState", () => {
  it("renders friendly formatted message and invokes retry", () => {
    const onRetry = vi.fn();
    render(
      <QueryErrorState
        title="Could not load file"
        error={new TypeError("Failed to fetch")}
        onRetry={onRetry}
      />
    );
    expect(screen.getByText("Could not load file")).toBeInTheDocument();
    expect(
      screen.getByText(/Cannot reach the OpenResearchStudio server/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders compact alert variant without leaking raw HTML", () => {
    render(
      <QueryErrorState
        compact
        title="Papers unavailable"
        error="<!DOCTYPE html><html>502</html>"
        fallback="Try again shortly."
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Try again shortly.")).toBeInTheDocument();
    expect(screen.queryByText(/<!DOCTYPE/i)).not.toBeInTheDocument();
  });
});
