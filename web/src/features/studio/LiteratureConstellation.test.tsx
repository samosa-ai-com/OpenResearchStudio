import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { LiteratureConstellation, type ConstellationPaper } from "./LiteratureConstellation";

const SAMPLE_PAPERS: ConstellationPaper[] = [
  {
    id: "p1",
    title: "Alpha Sleep Staging 2024",
    year: 2024,
    venue: "Nature Methods",
    doi: "10.1000/alpha",
    purpose: "core-cited",
    symlink_path: "literature/pdfs/alpha.pdf",
    is_retracted: false,
  },
  {
    id: "p2",
    title: "Beta Sleep Benchmarks 2024",
    year: 2024,
    venue: "PLOS Biology",
    doi: null,
    purpose: "background",
    symlink_path: null,
    is_retracted: false,
  },
  {
    id: "p3",
    title: "Gamma Historic Study 2019",
    year: 2019,
    venue: "eLife",
    doi: "10.1000/gamma",
    purpose: "background",
    symlink_path: null,
    is_retracted: false,
  },
];

describe("LiteratureConstellation", () => {
  it("shows same-year papers list when clicking a node and lets users switch papers within that year", () => {
    const onSelect = vi.fn();
    render(
      <MemoryRouter>
        <LiteratureConstellation
          papers={SAMPLE_PAPERS}
          projectSlug="sleep-study"
          onSelectPaper={onSelect}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByTestId("constellation-node-p1"));
    expect(screen.getByTestId("constellation-inspector")).toHaveTextContent("Alpha Sleep Staging 2024");
    expect(screen.getByTestId("constellation-open-pdf")).toHaveAttribute(
      "href",
      "/projects/sleep-study/files?path=literature%2Fpdfs%2Falpha.pdf"
    );

    const yearList = screen.getByTestId("constellation-year-list");
    expect(yearList).toHaveTextContent("Papers from 2024 (2)");
    expect(yearList).toHaveTextContent("Alpha Sleep Staging 2024");
    expect(yearList).toHaveTextContent("Beta Sleep Benchmarks 2024");
    expect(yearList).not.toHaveTextContent("Gamma Historic Study 2019");

    fireEvent.click(screen.getByTestId("constellation-year-item-p2"));
    expect(screen.getByTestId("constellation-inspector")).toHaveTextContent("Beta Sleep Benchmarks 2024");
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: "p2" }));
  });
});
