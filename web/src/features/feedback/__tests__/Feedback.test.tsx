import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HowStudioWorksBanner } from "@/features/setup/components/HowStudioWorksBanner";
import { studioApi } from "@/features/studio/studioApi";
import { FeedbackDialog } from "../FeedbackDialog";
import { QuickFeedbackBar } from "../QuickFeedbackBar";

vi.mock("@/features/studio/studioApi", () => ({
  studioApi: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

const postMock = vi.mocked(studioApi.post);

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("FeedbackDialog", () => {
  it("submits explicit user feedback and displays confirmation", async () => {
    postMock.mockResolvedValueOnce({ sent: true, feedback_id: 101 });
    render(<FeedbackDialog open={true} onClose={vi.fn()} defaultSurface="setup_wizard" />);

    fireEvent.click(screen.getByTestId("feedback-category-feature_request"));
    fireEvent.change(screen.getByTestId("feedback-message-input"), {
      target: { value: "Please add an export shortcut." },
    });
    fireEvent.click(screen.getByTestId("feedback-submit-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("feedback-success")).toBeInTheDocument();
    });
    expect(postMock).toHaveBeenCalledWith("/telemetry/feedback", {
      category: "feature_request",
      sentiment: "neutral",
      surface: "setup_wizard",
      message: "Please add an export shortcut.",
    });
  });

  it("shows friendly notice when local source build is unconfigured", async () => {
    postMock.mockResolvedValueOnce({
      sent: false,
      reason: "unconfigured",
      detail: "Feedback server is only configured in release builds.",
    });
    render(<FeedbackDialog open={true} onClose={vi.fn()} defaultSurface="projects_home" />);

    fireEvent.change(screen.getByTestId("feedback-message-input"), {
      target: { value: "Testing local build feedback behavior." },
    });
    fireEvent.click(screen.getByTestId("feedback-submit-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("feedback-notice")).toHaveTextContent(
        "Feedback server is only configured in release builds."
      );
    });
  });
});

describe("QuickFeedbackBar", () => {
  it("sends thumbs-up signal and expands reason pills on thumbs-down", async () => {
    postMock.mockResolvedValue({ recorded: true });
    const { rerender } = render(<QuickFeedbackBar surface="literature_map" />);

    fireEvent.click(screen.getByTestId("quick-feedback-up-literature_map"));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith("/telemetry/ui-feedback", {
        surface: "literature_map",
        sentiment: "up",
      });
    });
    expect(screen.getByText("Thanks!")).toBeInTheDocument();

    rerender(<QuickFeedbackBar key="second" surface="knowledge_graph" />);
    fireEvent.click(screen.getByTestId("quick-feedback-down-knowledge_graph"));
    fireEvent.click(screen.getByTestId("quick-feedback-reason-confusing"));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith("/telemetry/ui-feedback", {
        surface: "knowledge_graph",
        sentiment: "down",
        reason: "confusing",
      });
    });
  });
});

describe("HowStudioWorksBanner", () => {
  it("renders full mode in Setup and dismisses compact mode when projects exist", () => {
    const { unmount } = render(
      <MemoryRouter>
        <HowStudioWorksBanner variant="full" defaultExpanded={true} />
      </MemoryRouter>
    );
    expect(screen.getByTestId("how-studio-works-banner")).toHaveTextContent(
      "Talk to Your Coding Agent"
    );
    unmount();

    render(
      <MemoryRouter>
        <HowStudioWorksBanner variant="compact" hasProjects={true} />
      </MemoryRouter>
    );
    expect(screen.getByTestId("how-studio-works-compact")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Dismiss coding agent tip"));
    expect(screen.queryByTestId("how-studio-works-compact")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("ors.howItWorksDismissed.v1")).toBe("1");
  });
});
