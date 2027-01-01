import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppErrorBoundary, RouteErrorBoundary } from "./RouteErrorBoundary";

function ThrowChunkError() {
  throw new TypeError(
    "error loading dynamically imported module: http://example.test:8790/assets/servers-OLDHASH.js"
  );
}

function ThrowGenericError() {
  throw new Error("boom");
}

describe("RouteErrorBoundary & AppErrorBoundary", () => {
  it("renders friendly update-reload UX for stale dynamic import errors", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const router = createMemoryRouter(
        [
          {
            path: "/servers",
            element: <ThrowChunkError />,
            errorElement: <RouteErrorBoundary compact />,
          },
        ],
        { initialEntries: ["/servers"] }
      );
      render(<RouterProvider router={router} />);

      expect(screen.getByText("Studio was updated — reload required")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Reload Studio" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Go to Projects" })).toBeInTheDocument();
      expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("renders generic error fallback with collapsible technical details", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const router = createMemoryRouter(
        [
          {
            path: "/boom",
            element: <ThrowGenericError />,
            errorElement: <RouteErrorBoundary />,
          },
        ],
        { initialEntries: ["/boom"] }
      );
      render(<RouterProvider router={router} />);

      expect(screen.getByText("Something went wrong on this page")).toBeInTheDocument();
      expect(screen.getByText("Technical details")).toBeInTheDocument();
      expect(screen.getByText(/Message: boom/)).toBeInTheDocument();
      expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("AppErrorBoundary catches throwing children and recovers via Try Again", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Outer state toggles child cleanly when Try Again resets the boundary
      function Harness() {
        const [broken, setBroken] = useState(true);
        return (
          <div>
            <button type="button" onClick={() => setBroken(false)}>
              Fix child
            </button>
            <AppErrorBoundary compact>
              {broken ? <ThrowGenericError /> : <div>Child recovered</div>}
            </AppErrorBoundary>
          </div>
        );
      }

      render(<Harness />);
      expect(screen.getByText("Something went wrong on this page")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Fix child" }));
      fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
      expect(screen.getByText("Child recovered")).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });
});
