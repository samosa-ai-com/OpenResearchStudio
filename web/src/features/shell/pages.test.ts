import { describe, expect, it } from "vitest";
import { routes } from "@/router";
import { findPage, pageTitle, SECTIONS } from "./pages";

const pages = SECTIONS.flatMap((section) => section.pages);

describe("pages", () => {
  it("lists every page of the app exactly once", () => {
    const listed = pages.map((page) => page.path).sort();
    const routed = routes
      .flatMap((route) => [route, ...(route.children ?? [])])
      .map((route) => (route.index ? "/" : `/${(route.path ?? "").replace(/^\//, "")}`))
      .filter((path) => !path.includes(":") && !path.includes("*"));
    expect(listed).toEqual([...new Set(routed)].sort());
  });

  it("finds the section a page belongs to", () => {
    expect(findPage("/tools").section?.label).toBe("Connections");
    expect(findPage("/logs/").section?.label).toBe("Settings");
    expect(findPage("/projects/a/files").section?.label).toBe("Projects");
    expect(findPage("/nowhere")).toEqual({});
  });

  it("names the browser tab after the page", () => {
    expect(pageTitle("/inbox")).toBe("Inbox · OpenResearchStudio");
    expect(pageTitle("/projects/a/files", "Study A")).toBe(
      "Files & Comments · Study A · OpenResearchStudio"
    );
    expect(pageTitle("/nowhere")).toBe("OpenResearchStudio");
  });
});
