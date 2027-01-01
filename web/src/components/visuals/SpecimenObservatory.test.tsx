import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InkParticleEngine } from "./inkParticleEngine";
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

  it("never doubles requestAnimationFrame loops across 20 specimen cycles", () => {
    const queue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    let maxConcurrent = 0;

    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      queue.set(id, cb);
      maxConcurrent = Math.max(maxConcurrent, queue.size);
      return id;
    });
    const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      queue.delete(id);
    });
    let fakeNow = 0;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillStyle: "",
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((type: string) =>
      type === "2d" ? mockCtx : null
    );

    const transitions: number[] = [];
    const canvas = document.createElement("canvas");
    const engine = new InkParticleEngine({
      canvas,
      specimens: SPECIMEN_SHAPES,
      points: 60,
      holdSeconds: 6.5,
      morphSeconds: 1.4,
      onIndexChange: (idx) => transitions.push(idx),
    });

    try {
      // Simulate 160s in 50ms steps (~20 full hold+morph cycles of 7.9s each).
      const stepMs = 50;
      const totalSteps = Math.floor(160_000 / stepMs);
      for (let i = 0; i < totalSteps; i++) {
        fakeNow += stepMs;
        const pending = Array.from(queue.entries());
        queue.clear();
        for (const [, cb] of pending) {
          cb(fakeNow);
        }
        expect(queue.size).toBeLessThanOrEqual(1);
      }

      expect(maxConcurrent).toBe(1);
      // Expected ~20 transitions (160 / 7.9 ≈ 20.25); runaway doubling would hit hundreds+.
      expect(transitions.length).toBeGreaterThanOrEqual(18);
      expect(transitions.length).toBeLessThanOrEqual(22);
    } finally {
      engine.destroy();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });
});
