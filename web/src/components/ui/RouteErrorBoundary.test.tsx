import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppErrorBoundary, RouteErrorBoundary, SectionErrorBoundary } from "./RouteErrorBoundary";
import { renderMarkdownHtml } from "@/features/studio/files/fileTreeUtils";

function ThrowChunkError(): never {
  throw new TypeError(
    "error loading dynamically imported module: http://example.test:8790/assets/servers-OLDHASH.js"
  );
}

function ThrowGenericError(): never {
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

  it("SectionErrorBoundary auto-resets when resetKeys change and serializes plain objects", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      function ThrowObj(): never {
        throw { code: "BAD_ARTIFACT", hint: "missing table" };
      }

      function Harness() {
        const [fileKey, setFileKey] = useState("bad.md");
        return (
          <div>
            <button type="button" onClick={() => setFileKey("good.md")}>
              Switch file
            </button>
            <SectionErrorBoundary title="Preview failed" resetKeys={[fileKey]}>
              {fileKey === "bad.md" ? <ThrowObj /> : <div>Healthy preview</div>}
            </SectionErrorBoundary>
          </div>
        );
      }

      render(<Harness />);
      expect(screen.getByText("Preview failed")).toBeInTheDocument();
      expect(screen.getByText(/BAD_ARTIFACT/)).toBeInTheDocument();
      expect(screen.queryByText("[object Object]")).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Switch file" }));
      expect(screen.getByText("Healthy preview")).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("renderMarkdownHtml caps deeply nested blockquotes without stack overflow", () => {
    const deep = "> ".repeat(40) + "leaf text";
    const html = renderMarkdownHtml(deep);
    expect(html).toContain("leaf text");
    expect(renderMarkdownHtml(null as unknown as string)).toBe("");
  });
});
