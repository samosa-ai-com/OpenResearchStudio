/**
 * Human-readable labels for OpenResearchStudio lifecycle stages, gates, and autonomy modes.
 */

export const STAGE_LABELS: Record<string, string> = {
  init: "Initiation",
  lit_review: "Literature Review",
  gap_hypothesis: "Gap & Hypotheses",
  study_and_protocol_design: "Study & Protocol Design",
  data_discovery: "Data Discovery & Pilot",
  live_data_collection: "Live Data Collection",
  full_analysis: "Full Analysis",
  journal_match: "Target Journal Match",
  drafting: "Manuscript Drafting",
  peer_review: "Peer Review",
  submission_bundle: "Submission Bundle",
};

export const GATE_LABELS: Record<string, string> = {
  gate_1_direction: "Gate 1 · Direction & Hypotheses",
  gate_2_data_prereg: "Gate 2 · Data & Preregistration",
  gate_3_analysis_lock: "Gate 3 · Analysis & Claims Lock",
  gate_4_journal: "Gate 4 · Target Venue & Guidelines",
  gate_5_presubmission: "Gate 5 · Pre-Submission Sign-Off",
};

export const GATE_SHORT_LABELS: Record<string, string> = {
  gate_1_direction: "Gate 1",
  gate_2_data_prereg: "Gate 2",
  gate_3_analysis_lock: "Gate 3",
  gate_4_journal: "Gate 4",
  gate_5_presubmission: "Gate 5",
};

export const GATE_STATUS_LABELS: Record<string, string> = {
  locked: "Locked",
  pending: "Needs Review",
  approved: "Approved",
  waived: "Waived",
  delegated_approved: "Approved by an agent",
  rejected: "Rejected",
  revision_requested: "Revision Requested",
};

export const AUTONOMY_MODE_LABELS: Record<string, string> = {
  supervised: "Supervised (Human-Signed)",
  delegated_gates: "Delegated Gates",
  autopilot_to_submission: "Autopilot to Gate 5",
};

export const TASK_STATUS_LABELS: Record<string, string> = {
  pending: "Not started",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
};

export const PRIVACY_TIER_LABELS: Record<string, string> = {
  public: "Public",
  deidentified: "De-identified",
  "restricted-phi": "Patient data",
};

export const PRIVACY_TIER_NOTES: Record<string, string> = {
  public: "Anyone may see it.",
  deidentified: "No names or other direct identifiers.",
  "restricted-phi": "Cloud agents cannot see its rows.",
};

/** How much a change to the study affects it, in plain words. */
export function describePivotImpact(impactClass: string): {
  tone: "warning" | "neutral";
  text: string;
} {
  if (impactClass === "Class A") return { tone: "warning", text: "Large change" };
  if (impactClass === "Class B") return { tone: "warning", text: "Medium change" };
  if (impactClass === "Class C") return { tone: "neutral", text: "Small change" };
  return { tone: "warning", text: impactClass };
}

export function humanizeStage(stage: string | null | undefined): string {
  if (!stage) return "Unknown";
  return STAGE_LABELS[stage] ?? stage.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanizeGate(gateKey: string | null | undefined, short = false): string {
  if (!gateKey) return "Gate";
  if (short) return GATE_SHORT_LABELS[gateKey] ?? gateKey.replace(/_/g, " ");
  return GATE_LABELS[gateKey] ?? gateKey.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanizeGateStatus(status: string | null | undefined): string {
  if (!status) return "Locked";
  return GATE_STATUS_LABELS[status] ?? status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanizeAutonomyMode(mode: string | null | undefined): string {
  if (!mode) return AUTONOMY_MODE_LABELS.supervised;
  return AUTONOMY_MODE_LABELS[mode] ?? mode.replace(/_/g, " ");
}

/** "1 gate", "3 gates". Pass the plural when adding an "s" is wrong. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Gate 1, Gate 2 and Gate 3" */
export function joinWords(words: string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** Why a project's recorded phase and its files disagree, without the keys the server uses. */
export function describePhaseDrift(drift: {
  recorded_phase: string;
  detected_stage: string;
  bypassed_gates: string[];
}): string {
  const phases = `The files already look like ${humanizeStage(drift.detected_stage)}, but the project is recorded at ${humanizeStage(drift.recorded_phase)}`;
  const gates = drift.bypassed_gates.map((gate) => humanizeGate(gate, true));
  if (gates.length === 0) return `${phases}.`;
  return `${phases}, and ${joinWords(gates)} ${gates.length === 1 ? "is" : "are"} not signed off.`;
}
