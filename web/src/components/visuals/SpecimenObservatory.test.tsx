import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpecimenObservatory } from "./SpecimenObservatory";
import {
  findSpecimenIndexForDomain,
  orderSpecimensForDomains,
  SPECIMEN_SHAPES,
} from "./specimenShapes";

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

describe("specimenShapes", () => {
  it("exposes 16 deterministic, finite, normalized 3D specimens", () => {
    expect(SPECIMEN_SHAPES).toHaveLength(16);
    const ids = new Set(SPECIMEN_SHAPES.map((s) => s.id));
    expect(ids.size).toBe(16);

    for (const spec of SPECIMEN_SHAPES) {
      const a = spec.build(120);
      const b = spec.build(120);
      expect(a.positions).toHaveLength(120 * 3);
      expect(a.normals).toHaveLength(120 * 3);
      expect(a.shade).toHaveLength(120);
      // Deterministic output
      expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
      for (let i = 0; i < a.positions.length; i++) {
        expect(Number.isFinite(a.positions[i])).toBe(true);
        expect(Math.abs(a.positions[i])).toBeLessThanOrEqual(1.15);
      }
      for (let i = 0; i < a.shade.length; i++) {
        expect(Number.isFinite(a.shade[i])).toBe(true);
        expect(a.shade[i]).toBeGreaterThanOrEqual(0);
        expect(a.shade[i]).toBeLessThanOrEqual(1);
      }
    }
  });

  it("prioritizes matching domain packs without dropping any specimen", () => {
    const ordered = orderSpecimensForDomains(["biomedical-engineering"]);
    expect(ordered).toHaveLength(16);
    expect(ordered[0].domainPacks).toContain("biomedical-engineering");
    expect(findSpecimenIndexForDomain(ordered, "biomedical-engineering")).toBe(0);
  });
});

describe("SpecimenObservatory", () => {
  it("renders cleanly and supports Next, Pause/Play, and Hide/Show", () => {
    render(<SpecimenObservatory activeDomainPacks={["biomedical-engineering"]} />);

    expect(screen.getByTestId("specimen-observatory")).toBeInTheDocument();
    const initialName = screen.getByTestId("observatory-name").textContent;
    expect(screen.getByText("1/16")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("observatory-next-btn"));
    expect(screen.getByTestId("observatory-name").textContent).not.toBe(initialName);
    expect(screen.getByText("2/16")).toBeInTheDocument();

    const pauseBtn = screen.getByTestId("observatory-pause-btn");
    expect(pauseBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pauseBtn);
    expect(pauseBtn).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("observatory-hide-btn"));
    expect(screen.queryByTestId("specimen-observatory")).not.toBeInTheDocument();
    expect(screen.getByTestId("observatory-show-btn")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("observatory-show-btn"));
    expect(screen.getByTestId("specimen-observatory")).toBeInTheDocument();
  });
});
