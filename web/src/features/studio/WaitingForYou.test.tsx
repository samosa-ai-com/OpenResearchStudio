import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { WaitingBreakdown } from "./WaitingForYou";
import type { LiveStudioStatusResponse } from "./useLiveStudioStatus";

function emptyUrgentStatus(
  overrides: Partial<LiveStudioStatusResponse["attention"]> = {}
): LiveStudioStatusResponse {
  return {
    state: "idle",
    updated_at: "2026-12-31T12:00:00Z",
    in_flight: [],
    active_agents: [],
    active_project: null,
    ongoing_tasks: [],
    attention: {
      pending_gates: [],
      pending_gates_count: 0,
      pending_pivots_count: 0,
      pending_human_tasks_count: 0,
      open_human_requests_count: 0,
      open_paywall_count: 0,
      open_templates_count: 0,
      phase_drift_projects_count: 0,
      open_comments: 0,
      open_comments_by_project: [],
      proposed_memories: 0,
      total_actionable_count: 0,
      ...overrides,
    },
    recent_activity: [],
  };
}

describe("WaitingBreakdown", () => {
  it("shows open comments (falling back to alerts inbox) and proposed memories when urgent waiting is 0", () => {
    render(
      <MemoryRouter>
        <WaitingBreakdown
          status={emptyUrgentStatus({ open_comments: 3, proposed_memories: 2 })}
        />
      </MemoryRouter>
    );

    const commentsLink = screen.getByRole("link", { name: "3 open comments" });
    expect(commentsLink).toHaveAttribute("href", "/inbox?tab=alerts");

    const memoriesLink = screen.getByRole("link", { name: "2 proposed memories" });
    expect(memoriesLink).toHaveAttribute("href", "/hub?tab=memory");
  });

  it("links open comments straight to the project files tab when project metadata exists", () => {
    render(
      <MemoryRouter>
        <WaitingBreakdown
          status={emptyUrgentStatus({
            open_comments: 1,
            open_comments_by_project: [
              { project_slug: "gait-study", project_name: "Gait Study", open_count: 1, blocker_count: 0 },
            ],
          })}
        />
      </MemoryRouter>
    );

    expect(screen.getByRole("link", { name: "1 open comment" })).toHaveAttribute(
      "href",
      "/projects/gait-study/files"
    );
  });
});
