import { describe, expect, it } from "vitest";
import { buildInboxItems, countByKind } from "./items";
import type { InboxResponse } from "./types";

const project = { project_slug: "study-a", project_name: "Study A" };
const paper = (id: string, slug = "study-a") => ({
  id,
  title: `Paper ${id}`,
  doi: null,
  publisher_url: "",
  project_slug: slug,
  project_name: slug,
});
const task = (id: string, owner: string, status: string) => ({
  ...project,
  id,
  project_id: "p1",
  title: id,
  description: "",
  owner,
  phase: "drafting",
  category: "general",
  status,
  updated_at: "",
});

const data: InboxResponse = {
  requests: [],
  counts: { open: 0, fulfilled: 0, dismissed: 0, blocking: 0, open_paywall: 70 },
  pending_gates: [
    { ...project, gate_key: "gate_1_direction", status: "revision_requested", title: "", summary: "" },
    { ...project, gate_key: "gate_2_data_prereg", status: "pending", title: "", summary: "" },
  ],
  open_human_tasks: [task("mine", "human", "pending"), task("stuck", "ai", "blocked")],
  open_paywall_items: [paper("1"), paper("2"), paper("3", "study-b")],
  open_template_items: [],
  blocker_comments: [
    { ...project, id: "c1", artifact_path: "a.md", body: "Moved text", severity: "minor", author_role: "" },
    { ...project, id: "c2", artifact_path: "a.md", body: "Wrong unit", severity: "blocker", author_role: "" },
  ],
};

describe("buildInboxItems", () => {
  const items = buildInboxItems(data);

  it("puts what holds up work first", () => {
    expect(items.map((item) => [item.id, item.blocking])).toEqual([
      ["gate:study-a:gate_2_data_prereg", true],
      ["task:stuck", true],
      ["comment:c2", true],
      ["gate:study-a:gate_1_direction", false],
      ["task:mine", false],
      ["comment:c1", false],
      ["papers:study-a", false],
      ["papers:study-b", false],
    ]);
  });

  it("gives the papers of one project a single row that counts them all", () => {
    const [many, one] = items.filter((item) => item.kind === "media");
    expect(many).toMatchObject({ count: 2, title: "2 paywalled papers need a PDF" });
    expect(one).toMatchObject({ count: 1, title: "Paper 3" });
  });

  it("counts from the server's totals where the list is cut short", () => {
    expect(countByKind(data, items)).toMatchObject({ gates: 2, tasks: 2, alerts: 2, media: 70, all: 76 });
  });
});
