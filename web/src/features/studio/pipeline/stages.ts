import type { PhaseDriftSummary } from "../studioApi";

/** The way through a study, and the gate that has to be signed at the end of a stage. */
export const LIFECYCLE_STAGES: ReadonlyArray<{
  label: string;
  phases: readonly string[];
  gateAfter?: string;
}> = [
  { label: "Init", phases: ["init"] },
  { label: "Literature", phases: ["lit_review", "gap_hypothesis"], gateAfter: "gate_1_direction" },
  { label: "Protocol", phases: ["study_and_protocol_design"] },
  { label: "Data", phases: ["data_discovery"] },
  { label: "Collection", phases: ["live_data_collection"], gateAfter: "gate_2_data_prereg" },
  { label: "Analysis", phases: ["full_analysis"], gateAfter: "gate_3_analysis_lock" },
  { label: "Journal", phases: ["journal_match"], gateAfter: "gate_4_journal" },
  { label: "Draft & Review", phases: ["drafting", "peer_review"], gateAfter: "gate_5_presubmission" },
  { label: "Bundle", phases: ["submission_bundle"] },
];

export type StageState = "done" | "current" | "ahead" | "todo";

export interface StageProgress {
  current: number;
  /** "ahead": files of that stage exist although the project is not recorded there yet. */
  stateOf: (index: number) => StageState;
}

function stageIndex(phase: string): number {
  return Math.max(
    0,
    LIFECYCLE_STAGES.findIndex((stage) => stage.phases.includes(phase))
  );
}

export function stageProgress(
  phase: string,
  drift?: Pick<PhaseDriftSummary, "out_of_sync" | "detected_stage"> | null
): StageProgress {
  const current = stageIndex(phase);
  const reached = drift?.out_of_sync ? Math.max(current, stageIndex(drift.detected_stage)) : current;
  return {
    current,
    stateOf: (index) =>
      index < current ? "done" : index === current ? "current" : index <= reached ? "ahead" : "todo",
  };
}
