"""Adaptive non-linear research lifecycle state machine & calibrated 3-tier gate enforcement."""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

STAGES: tuple[str, ...] = (
    "init",
    "lit_review",
    "gap_hypothesis",
    "study_and_protocol_design",
    "data_discovery",
    "live_data_collection",
    "full_analysis",
    "journal_match",
    "drafting",
    "peer_review",
    "submission_bundle",
)

STAGE_ORDER: dict[str, int] = {stage: idx for idx, stage in enumerate(STAGES)}

VALID_RIGOR_MODES = frozenset({"exploratory", "standard", "preregistered_clinical"})
RIGOR_ORDER: dict[str, int] = {
    "exploratory": 0,
    "standard": 1,
    "preregistered_clinical": 2,
}
VALID_AUTONOMY_MODES = frozenset({"supervised", "delegated_gates", "autopilot_to_submission"})
DELEGABLE_GATES: frozenset[str] = frozenset(
    {
        "gate_1_direction",
        "gate_2_data_prereg",
        "gate_3_analysis_lock",
        "gate_4_journal",
    }
)
GATE_ORDER_LIST: tuple[str, ...] = (
    "gate_1_direction",
    "gate_2_data_prereg",
    "gate_3_analysis_lock",
    "gate_4_journal",
    "gate_5_presubmission",
)
GATE_ORDER_INDEX: dict[str, int] = {gk: idx for idx, gk in enumerate(GATE_ORDER_LIST)}
SATISFIED_GATE_STATUSES = frozenset({"approved", "waived", "delegated_approved"})

_AUTONOMY_ALL_ALIASES = frozenset(
    {
        "all",
        "all_delegable",
        "autopilot",
        "autopilot_to_submission",
        "g1-g4",
        "g1..g4",
        "gate_1_direction..gate_4_journal",
        "gate_1_direction-gate_4_journal",
    }
)
_AUTONOMY_SINGLE_ALIASES: dict[str, str] = {
    "g1": "gate_1_direction",
    "gate_1": "gate_1_direction",
    "gate_1_direction": "gate_1_direction",
    "g2": "gate_2_data_prereg",
    "gate_2": "gate_2_data_prereg",
    "gate_2_data_prereg": "gate_2_data_prereg",
    "g3": "gate_3_analysis_lock",
    "gate_3": "gate_3_analysis_lock",
    "gate_3_analysis_lock": "gate_3_analysis_lock",
    "g4": "gate_4_journal",
    "gate_4": "gate_4_journal",
    "gate_4_journal": "gate_4_journal",
}
_AUTONOMY_RANGE_RE = re.compile(r"^g(?:ate_)?([1-9][0-9]*)(?:\.\.|-)g(?:ate_)?([1-9][0-9]*)$")


def parse_autonomy_request_spec(
    raw_spec: str | Sequence[str] | None,
    *,
    default_all_if_empty: bool = False,
) -> tuple[list[str], list[str]]:
    """Parse autonomy gate spec/shorthand into `(canonical_delegable_gates, rejected_tokens)`.

    Accepts exact gate keys (`gate_1_direction`..`gate_4_journal`), shorthands (`G1`..`G4`,
    `G1-G4`, `G1..G3`, `gate_1_direction..gate_4_journal`, `all`, `autopilot_to_submission`),
    and hard-rejects `G5`, `gate_5`, `gate_5_presubmission`, out-of-range ranges, or unknown tokens.
    """
    delegable_list = list(GATE_ORDER_LIST[:4])
    if raw_spec is None:
        return (delegable_list, []) if default_all_if_empty else ([], [])

    if isinstance(raw_spec, str):
        stripped = raw_spec.strip()
        if not stripped:
            return (delegable_list, []) if default_all_if_empty else ([], [])
        tokens = [t.strip() for t in re.split(r"[,;\n]+", stripped) if t.strip()]
    else:
        tokens = [str(t).strip() for t in raw_spec if str(t).strip()]
        if not tokens:
            return (delegable_list, []) if default_all_if_empty else ([], [])

    selected: set[str] = set()
    rejected: list[str] = []
    for tok in tokens:
        norm = re.sub(r"\s+", "", tok).replace("\u2013", "-").replace("\u2014", "-").lower()
        if not norm:
            continue
        if norm in _AUTONOMY_ALL_ALIASES:
            selected.update(delegable_list)
            continue
        if norm in _AUTONOMY_SINGLE_ALIASES:
            selected.add(_AUTONOMY_SINGLE_ALIASES[norm])
            continue
        m_range = _AUTONOMY_RANGE_RE.fullmatch(norm)
        if m_range:
            start_n = int(m_range.group(1))
            end_n = int(m_range.group(2))
            if 1 <= start_n <= end_n <= 4:
                selected.update(GATE_ORDER_LIST[start_n - 1 : end_n])
                continue
            rejected.append(tok)
            continue
        rejected.append(tok)

    ordered = [g for g in delegable_list if g in selected]
    return ordered, rejected

GATES: tuple[dict[str, Any], ...] = (
    {
        "gate_key": "gate_1_direction",
        "title": "Gate 1 — Research Direction & Hypotheses",
        "unlocks_stage": "study_and_protocol_design",
        "required_artifacts": ["literature/gap_map.md", "protocol/hypotheses.md"],
    },
    {
        "gate_key": "gate_2_data_prereg",
        "title": "Gate 2 — Data Feasibility & Preregistration",
        "unlocks_stage": "full_analysis",
        "required_artifacts": ["protocol/pilot_report_card.json", "protocol/preregistration.md"],
    },
    {
        "gate_key": "gate_3_analysis_lock",
        "title": "Gate 3 — Analysis Results & Claims Lock",
        "unlocks_stage": "journal_match",
        "required_artifacts": ["results/"],
    },
    {
        "gate_key": "gate_4_journal",
        "title": "Gate 4 — Target Venue & Guidelines",
        "unlocks_stage": "drafting",
        "required_artifacts": ["protocol/journal_selection.yaml"],
    },
    {
        "gate_key": "gate_5_presubmission",
        "title": "Gate 5 — Pre-Submission Sign-Off",
        "unlocks_stage": "submission_bundle",
        "required_artifacts": ["manuscript/"],
    },
)

VALID_GATE_KEYS = frozenset(g["gate_key"] for g in GATES)

# Base strict matrix (used verbatim for `preregistered_clinical`).
STAGE_REQUIRED_GATE: dict[str, str] = {
    "study_and_protocol_design": "gate_1_direction",
    "data_discovery": "gate_1_direction",
    "live_data_collection": "gate_1_direction",
    "full_analysis": "gate_2_data_prereg",
    "journal_match": "gate_3_analysis_lock",
    "drafting": "gate_4_journal",
    "peer_review": "gate_4_journal",
    "submission_bundle": "gate_5_presubmission",
}

# Standard default: allow exploratory data_discovery/pilot BEFORE Gate 1,
# and treat Gate 4 (journal selection) as soft/advisory during drafting/peer_review.
_STANDARD_STAGE_GATES: dict[str, str] = {
    "study_and_protocol_design": "gate_1_direction",
    "live_data_collection": "gate_1_direction",
    "full_analysis": "gate_2_data_prereg",
    "journal_match": "gate_3_analysis_lock",
    "submission_bundle": "gate_5_presubmission",
}

# Exploratory / brownfield mode: only Gate 3 (results lock) and Gate 5 (pre-submission) hard-check.
_EXPLORATORY_STAGE_GATES: dict[str, str] = {
    "journal_match": "gate_3_analysis_lock",
    "submission_bundle": "gate_5_presubmission",
}

STAGE_ALLOWED_NEXT_ACTIONS: dict[str, list[str]] = {
    "init": ["advance_phase", "update_human_ai_task", "skills_recommend", "write_project_file", "search_literature", "discover_datasets", "memory_search"],
    "lit_review": ["save_paper", "manage_papers", "queue_paywalled_papers", "get_paywall_batch", "resolve_paywalled_papers", "query_literature_cache", "request_human_action", "write_project_file", "search_literature", "search_workspace", "memory_search", "memory_record", "request_gate_review", "advance_phase"],
    "gap_hypothesis": ["write_project_file", "discover_datasets", "run_pilot_dry_run", "request_gate_review", "advance_phase"],
    "study_and_protocol_design": ["write_project_file", "update_human_ai_task", "discover_datasets", "request_human_action", "memory_search", "advance_phase"],
    "data_discovery": ["discover_datasets", "mine_literature_datasets", "download_open_dataset", "link_local_dataset", "run_pilot_dry_run", "scan_phi", "request_human_action", "write_project_file", "search_workspace", "request_gate_review", "memory_search", "advance_phase"],
    "live_data_collection": ["log_collection_batch_qc", "request_human_action", "write_project_file", "propose_study_pivot", "request_gate_review", "advance_phase"],
    "full_analysis": ["run_project_job", "commit_analysis_run", "register_figure", "write_project_file", "run_deterministic_auditors", "search_workspace", "workspace_git_ops", "propose_study_pivot", "request_gate_review", "memory_record", "advance_phase"],
    "journal_match": ["match_journals", "select_journal", "queue_journal_template", "write_project_file", "manage_checklists", "workspace_git_ops", "request_human_action", "request_gate_review", "advance_phase"],
    "drafting": ["write_project_file", "compile_manuscript", "manage_papers", "manage_checklists", "commit_analysis_run", "register_figure", "run_deterministic_auditors", "search_workspace", "workspace_git_ops", "list_comments", "prepare_review_packet", "request_human_action", "memory_record", "advance_phase"],
    "peer_review": ["prepare_review_packet", "list_reviews", "compile_manuscript", "manage_checklists", "commit_analysis_run", "register_figure", "write_project_file", "run_deterministic_auditors", "search_workspace", "workspace_git_ops", "request_gate_review", "memory_record", "advance_phase"],
    "submission_bundle": ["export_submission_bundle", "compile_manuscript", "write_project_file", "manage_checklists", "list_reviews", "run_deterministic_auditors"],
}

GATE_PRECEDING_STAGE: dict[str, str] = {
    "gate_1_direction": "gap_hypothesis",
    "gate_2_data_prereg": "data_discovery",
    "gate_3_analysis_lock": "full_analysis",
    "gate_4_journal": "journal_match",
    "gate_5_presubmission": "peer_review",
}

UNIVERSAL_STAGE_SKILLS: dict[str, list[str]] = {
    "init": ["using-science-superpowers", "framing-research-questions"],
    "lit_review": [
        "comprehensive-literature-review",
        "systematic-review-screener",
        "visual-research-briefs",
        "surveying-prior-work",
        "literature-review",
    ],
    "gap_hypothesis": [
        "framing-research-questions",
        "comprehensive-literature-review",
        "surveying-prior-work",
    ],
    "study_and_protocol_design": [
        "method-and-parameter-justification",
        "dataset-independent-verification",
        "preregistering-analysis",
        "baseline-comparison-and-replication",
    ],
    "data_discovery": [
        "dataset-independent-verification",
        "baseline-comparison-and-replication",
        "establishing-feasibility-first",
        "preregistering-analysis",
    ],
    "live_data_collection": [
        "dataset-independent-verification",
        "investigating-anomalous-results",
        "preregistering-analysis",
    ],
    "full_analysis": [
        "method-and-parameter-justification",
        "verifying-results-before-claiming",
        "baseline-comparison-and-replication",
        "dataset-independent-verification",
        "executing-analysis",
    ],
    "journal_match": [
        "journal-matchmaker",
        "journal-template-migration",
        "style-journal-rewrite",
    ],
    "drafting": [
        "method-and-parameter-justification",
        "author-voice-and-minimal-edit",
        "verifying-results-before-claiming",
        "academic-writing-skills",
        "style-journal-rewrite",
    ],
    "peer_review": [
        "requesting-red-team-review",
        "receiving-critical-review",
        "paper-review",
        "method-and-parameter-justification",
        "comprehensive-literature-review",
        "dataset-independent-verification",
    ],
    "submission_bundle": ["cover-letter-drafter", "verifying-results-before-claiming"],
}

DOMAIN_STAGE_SKILLS: dict[str, dict[str, list[str]]] = {
    "biomedical-engineering": {
        "study_and_protocol_design": ["sample-size-power-calculator"],
        "full_analysis": [
            "biomed-stats-decision-tree",
            "leakage-free-ml-training",
            "biosignal-and-kinematics-dsp",
        ],
    },
    "mathematics": {
        "study_and_protocol_design": [
            "numerical-analysis-and-error-bounds",
            "math-proof-strategy-and-rigor",
        ],
        "full_analysis": [
            "math-proof-strategy-and-rigor",
            "formal-verification-lean-coq",
            "symbolic-and-exact-computation",
            "combinatorics-and-extremal-constructions",
            "sympy",
        ],
        "drafting": ["mathematical-exposition-and-ams-latex"],
        "peer_review": ["math-proof-audit-and-refereeing"],
    },
    "computer-science-ai": {
        "study_and_protocol_design": [
            "ml-experiment-reproducibility-and-compute",
            "dataset-contamination-and-eval-hygiene",
        ],
        "data_discovery": ["dataset-contamination-and-eval-hygiene"],
        "full_analysis": [
            "ml-benchmarking-and-ablation-rigor",
            "leakage-free-ml-training",
            "systems-and-algorithms-complexity-audit",
            "scikit-learn",
        ],
        "drafting": ["cs-ai-conference-writing-and-positioning"],
        "peer_review": ["cs-ai-reviewer-red-team"],
    },
    "physics-and-engineering": {
        "study_and_protocol_design": [
            "dimensional-analysis-and-scaling",
            "experimental-uncertainty-and-metrology",
        ],
        "data_discovery": ["experimental-uncertainty-and-metrology"],
        "full_analysis": [
            "numerical-pde-ode-verification-validation",
            "physical-modeling-and-control-diagnostics",
            "dimensional-analysis-and-scaling",
        ],
        "drafting": ["physics-engineering-manuscript-standards"],
        "peer_review": ["physics-engineering-referee-audit"],
    },
    "biology-and-life-sciences": {
        "study_and_protocol_design": ["bio-experimental-design-and-replication"],
        "full_analysis": ["omics-and-bioinformatics-qc", "bio-experimental-design-and-replication"],
        "drafting": ["life-sciences-manuscript-and-figures"],
        "peer_review": ["life-sciences-referee-audit"],
    },
    "neuroscience-and-psychology": {
        "study_and_protocol_design": ["psychometrics-and-behavioral-design"],
        "full_analysis": ["neuroimaging-and-electrophysiology-hygiene", "psychometrics-and-behavioral-design"],
        "drafting": ["apa-jars-and-neuro-reporting"],
        "peer_review": ["neuro-psych-referee-audit"],
    },
    "chemistry-and-materials": {
        "data_discovery": ["synthetic-characterization-and-purity"],
        "full_analysis": ["computational-chemistry-and-dft-rigor", "synthetic-characterization-and-purity"],
        "drafting": ["chemistry-materials-manuscript-standards"],
        "peer_review": ["chemistry-materials-referee-audit"],
    },
    "earth-climate-and-environment": {
        "data_discovery": ["geospatial-and-environmental-data-hygiene"],
        "full_analysis": ["climate-and-earth-system-evaluation", "geospatial-and-environmental-data-hygiene"],
        "drafting": ["earth-environment-manuscript-standards"],
        "peer_review": ["earth-environment-referee-audit"],
    },
    "statistics-and-data-science": {
        "study_and_protocol_design": ["statistical-simulation-ademp-design"],
        "full_analysis": ["bayesian-and-causal-inference-workflow", "statistical-simulation-ademp-design"],
        "drafting": ["statistics-manuscript-and-tables"],
        "peer_review": ["statistics-referee-audit"],
    },
    "economics-and-finance": {
        "study_and_protocol_design": ["econometric-identification-and-causal-design"],
        "full_analysis": ["empirical-finance-and-backtest-hygiene", "econometric-identification-and-causal-design"],
        "drafting": ["economics-aea-replication-and-writing"],
        "peer_review": ["economics-finance-referee-audit"],
    },
    "social-sciences-and-policy": {
        "data_discovery": ["survey-sampling-and-measurement-rigor"],
        "full_analysis": ["qualitative-and-mixed-methods-rigor", "survey-sampling-and-measurement-rigor"],
        "drafting": ["social-policy-manuscript-standards"],
        "peer_review": ["social-sciences-referee-audit"],
    },
    "humanities-law-and-interdisciplinary": {
        "lit_review": ["archival-and-primary-source-provenance"],
        "full_analysis": ["conceptual-argument-and-legal-analysis", "archival-and-primary-source-provenance"],
        "drafting": ["humanities-and-legal-writing-standards"],
        "peer_review": ["humanities-law-referee-audit"],
    },
}


def get_stage_skills(
    phase: str,
    domain_pack: str = "biomedical-engineering",
    secondary_domain_packs: list[str] | None = None,
) -> list[str]:
    """Return ordered recommended skill names for `(phase, domain_pack, secondary_domain_packs)`."""
    dp = (domain_pack or "biomedical-engineering").strip()
    sec_clean = [
        s.strip()
        for s in (secondary_domain_packs or [])
        if isinstance(s, str) and s.strip() and s.strip().lower() not in {"all", "general", "auto", dp.lower()}
    ]
    if not sec_clean and dp == "biomedical-engineering" and phase in STAGE_DEFAULT_SKILLS:
        return list(STAGE_DEFAULT_SKILLS[phase])
    primary_extras = (
        STAGE_DEFAULT_SKILLS.get(phase, [])
        if dp == "biomedical-engineering" and not sec_clean
        else DOMAIN_STAGE_SKILLS.get(dp, {}).get(phase, [])
    )
    secondary_extras: list[str] = []
    seen_sec: set[str] = set()
    for sp in sec_clean:
        if sp in seen_sec:
            continue
        seen_sec.add(sp)
        secondary_extras.extend(DOMAIN_STAGE_SKILLS.get(sp, {}).get(phase, [])[:2])
    universal = (
        STAGE_DEFAULT_SKILLS.get(phase, [])
        if dp == "biomedical-engineering"
        else UNIVERSAL_STAGE_SKILLS.get(phase, STAGE_DEFAULT_SKILLS.get(phase, []))
    )
    out: list[str] = []
    seen: set[str] = set()
    for name in [*primary_extras, *secondary_extras, *universal]:
        if name not in seen:
            seen.add(name)
            out.append(name)
    return out


STAGE_DEFAULT_SKILLS: dict[str, list[str]] = {
    "init": ["using-science-superpowers", "framing-research-questions"],
    "lit_review": [
        "comprehensive-literature-review",
        "systematic-review-screener",
        "visual-research-briefs",
        "surveying-prior-work",
        "literature-review",
    ],
    "gap_hypothesis": [
        "framing-research-questions",
        "comprehensive-literature-review",
        "surveying-prior-work",
    ],
    "study_and_protocol_design": [
        "method-and-parameter-justification",
        "dataset-independent-verification",
        "preregistering-analysis",
        "sample-size-power-calculator",
        "baseline-comparison-and-replication",
    ],
    "data_discovery": [
        "dataset-independent-verification",
        "baseline-comparison-and-replication",
        "establishing-feasibility-first",
        "preregistering-analysis",
    ],
    "live_data_collection": [
        "dataset-independent-verification",
        "investigating-anomalous-results",
        "preregistering-analysis",
    ],
    "full_analysis": [
        "method-and-parameter-justification",
        "biomed-stats-decision-tree",
        "leakage-free-ml-training",
        "baseline-comparison-and-replication",
        "verifying-results-before-claiming",
        "dataset-independent-verification",
        "biosignal-and-kinematics-dsp",
        "executing-analysis",
    ],
    "journal_match": [
        "journal-matchmaker",
        "journal-template-migration",
        "style-journal-rewrite",
    ],
    "drafting": [
        "method-and-parameter-justification",
        "author-voice-and-minimal-edit",
        "verifying-results-before-claiming",
        "academic-writing-skills",
        "style-journal-rewrite",
    ],
    "peer_review": [
        "requesting-red-team-review",
        "receiving-critical-review",
        "paper-review",
        "method-and-parameter-justification",
        "comprehensive-literature-review",
        "dataset-independent-verification",
    ],
    "submission_bundle": ["cover-letter-drafter", "verifying-results-before-claiming"],
}


def required_gate_for_stage(stage: str, rigor_mode: str = "standard") -> str | None:
    """Resolve the required prerequisite gate for `stage` given the project's `rigor_mode`."""
    mode = (rigor_mode or "standard").strip().lower()
    if mode == "exploratory":
        return _EXPLORATORY_STAGE_GATES.get(stage)
    if mode == "preregistered_clinical":
        return STAGE_REQUIRED_GATE.get(stage)
    return _STANDARD_STAGE_GATES.get(stage)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class GateRequiredError(RuntimeError):
    """Raised when an operation requires an approved or waived human gate."""

    def __init__(self, payload: dict[str, Any]) -> None:
        self.payload = payload
        super().__init__(payload.get("message", "Gate approval required."))


async def ensure_project_gates(conn: aiosqlite.Connection, project_id: str) -> None:
    """Create the 5 canonical Gate rows for a project if missing."""
    now = _utc_now_iso()
    for gate in GATES:
        await conn.execute(
            """
            INSERT OR IGNORE INTO gates (
                id, project_id, gate_key, status, required_artifacts,
                missing_checks_json, summary, reviewer_note, updated_at
            ) VALUES (?, ?, ?, 'locked', ?, '[]', '', '', ?)
            """,
            (
                str(uuid.uuid4()),
                project_id,
                gate["gate_key"],
                json.dumps(gate["required_artifacts"]),
                now,
            ),
        )
    await conn.commit()


async def get_gates(conn: aiosqlite.Connection, project_id: str) -> list[dict[str, Any]]:
    """List all gates for a project ordered Gate 1 -> Gate 5."""
    cursor = await conn.execute(
        "SELECT * FROM gates WHERE project_id = ? ORDER BY gate_key ASC",
        (project_id,),
    )
    rows = await cursor.fetchall()
    await cursor.close()
    meta_by_key = {g["gate_key"]: g for g in GATES}
    out: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item["title"] = meta_by_key.get(item["gate_key"], {}).get("title", item["gate_key"])
        item["unlocks_stage"] = meta_by_key.get(item["gate_key"], {}).get("unlocks_stage")
        item["required_artifacts"] = json.loads(item["required_artifacts"] or "[]")
        item["missing_checks"] = json.loads(item["missing_checks_json"] or "[]")
        item["brief_path"] = item.get("brief_path") or ""
        out.append(item)
    return out


async def check_gate_for_stage(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_slug: str,
    target_stage: str,
    base_url: str = "http://127.0.0.1:8790",
    current_phase: str | None = None,
    rigor_mode: str | None = None,
) -> dict[str, Any] | None:
    """Return a `GATE_REQUIRED` payload if `target_stage`'s prerequisite gate isn't satisfied."""
    if target_stage not in STAGE_ORDER:
        raise ValueError(f"Unknown stage {target_stage!r}; expected one of {list(STAGES)}.")

    if rigor_mode is None or current_phase is None:
        cur_p = await conn.execute(
            "SELECT current_phase, rigor_mode FROM projects WHERE id = ?",
            (project_id,),
        )
        prow = await cur_p.fetchone()
        await cur_p.close()
        if prow is not None:
            if current_phase is None:
                current_phase = str(prow["current_phase"] or "init")
            if rigor_mode is None:
                rigor_mode = str(prow["rigor_mode"] or "standard")

    # Backward/iterative transitions (e.g., drafting/peer_review -> full_analysis for sensitivity analysis)
    # never re-block on already-passed stages.
    if current_phase in STAGE_ORDER and STAGE_ORDER[target_stage] < STAGE_ORDER[current_phase]:
        return None

    required_gate = required_gate_for_stage(target_stage, rigor_mode or "standard")
    if not required_gate:
        return None
    cursor = await conn.execute(
        "SELECT status, required_artifacts, missing_checks_json FROM gates WHERE project_id = ? AND gate_key = ?",
        (project_id, required_gate),
    )
    row = await cursor.fetchone()
    await cursor.close()
    if row is not None and row["status"] in SATISFIED_GATE_STATUSES:
        return None

    req_artifacts = json.loads(row["required_artifacts"]) if row else []
    missing_checks = json.loads(row["missing_checks_json"]) if row else []
    return {
        "status": "GATE_REQUIRED",
        "gate": required_gate,
        "target_stage": target_stage,
        "rigor_mode": rigor_mode or "standard",
        "message": (
            f"Cannot enter '{target_stage}' until human signs off or waives '{required_gate}' "
            "in the OpenResearchStudio UI."
        ),
        "review_url": f"{base_url.rstrip('/')}/projects/{project_slug}/pipeline?gate={required_gate}",
        "required_artifacts": req_artifacts,
        "missing_checks": missing_checks,
    }


def parse_delegated_gates(
    raw: str | list[str] | None,
    autonomy_mode: str = "supervised",
) -> list[str]:
    """Return canonical ordered delegable gates authorized by the project's autonomy mode."""
    mode = (autonomy_mode or "supervised").strip().lower()
    if mode == "autopilot_to_submission":
        return [gk for gk in GATE_ORDER_LIST if gk in DELEGABLE_GATES]
    if mode != "delegated_gates":
        return []
    items: list[str] = []
    if isinstance(raw, list):
        items = [str(x).strip() for x in raw if str(x).strip()]
    elif isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                items = [str(x).strip() for x in parsed if str(x).strip()]
        except json.JSONDecodeError:
            items = [tok.strip() for tok in raw.split(",") if tok.strip()]
    allowed = {x for x in items if x in DELEGABLE_GATES}
    return [gk for gk in GATE_ORDER_LIST if gk in allowed]


def _normalize_impact_class(impact_class: str) -> str:
    raw = (impact_class or "").strip().lower()
    mapping = {
        "class a": "Class A",
        "a": "Class A",
        "major": "Class A",
        "class b": "Class B",
        "b": "Class B",
        "methodological": "Class B",
        "class c": "Class C",
        "c": "Class C",
        "minor": "Class C",
    }
    if raw not in mapping:
        raise ValueError(
            f"Invalid impact_class {impact_class!r}; expected 'Class A', 'Class B', or 'Class C'."
        )
    return mapping[raw]


def _check_required_artifacts_present(project_root: Path, required_artifacts: list[str]) -> list[str]:
    """Return any required artifact files/directories that are missing or empty."""
    missing: list[str] = []
    for raw_rel in required_artifacts:
        rel = str(raw_rel or "").strip().lstrip("/")
        if not rel:
            continue
        target = project_root / rel
        if rel.endswith("/"):
            if not _dir_has_real_files(
                target,
                ignore_names={".gitkeep", "README.md", "readme.md", "references.bib"},
                ignore_dirs={"template", "templates"},
            ):
                missing.append(rel)
        else:
            try:
                if not target.is_file() or target.stat().st_size == 0:
                    missing.append(rel)
            except OSError:
                missing.append(rel)
    return missing


async def set_project_autonomy_policy(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
    autonomy_mode: str,
    delegated_gates: list[str] | None = None,
    actor: str = "human",
    note: str = "",
    attestation: Any = None,
) -> dict[str, Any]:
    """Persist human-authorized standing gate autonomy policy with HMAC attestation."""
    mode = (autonomy_mode or "supervised").strip().lower()
    if mode not in VALID_AUTONOMY_MODES:
        raise ValueError(
            f"Invalid autonomy_mode {autonomy_mode!r}; expected one of {sorted(VALID_AUTONOMY_MODES)}."
        )
    if delegated_gates:
        forbidden = [g for g in delegated_gates if str(g).strip() == "gate_5_presubmission"]
        if forbidden:
            raise ValueError(
                "gate_5_presubmission (Pre-Submission Sign-Off) cannot be delegated; human sign-off is mandatory."
            )
    effective_gates = parse_delegated_gates(delegated_gates, mode)
    if mode == "delegated_gates" and not effective_gates:
        mode = "supervised"

    now = _utc_now_iso()
    att_id: str | None = None
    sig_hmac: str | None = None
    if attestation is not None:
        att_id = str(uuid.uuid4())
        payload = {
            "project_id": project_id,
            "autonomy_mode": mode,
            "delegated_gates": effective_gates,
            "actor": actor,
            "note": note.strip(),
            "granted_at": now,
        }
        sig_hmac = attestation.sign(payload)
        await conn.execute(
            """
            INSERT INTO attestations (id, project_id, action_type, subject_id, actor, payload_json, signature_hmac, key_fp, created_at)
            VALUES (?, ?, 'autonomy_policy', ?, ?, ?, ?, ?, ?)
            """,
            (
                att_id,
                project_id,
                mode,
                actor,
                json.dumps(payload),
                sig_hmac,
                attestation.key_fingerprint,
                now,
            ),
        )

    await conn.execute(
        """
        UPDATE projects
        SET autonomy_mode = ?, delegated_gates_json = ?, autonomy_attestation_id = ?, updated_at = ?
        WHERE id = ?
        """,
        (mode, json.dumps(effective_gates), att_id, now, project_id),
    )
    await conn.commit()

    from openresearchstudio.studio.projects import append_decision_log

    gates_desc = ", ".join(effective_gates) if effective_gates else "none"
    note_suffix = f" Note: {note.strip()}" if note.strip() else ""
    await append_decision_log(
        project_root,
        f"Autonomy policy updated to **`{mode}`** (delegated gates: {gates_desc}) by `{actor}`"
        + (f" (HMAC `{sig_hmac[:12]}`)." if sig_hmac else ".")
        + note_suffix,
    )
    return {
        "project_id": project_id,
        "autonomy_mode": mode,
        "delegated_gates": effective_gates,
        "autonomy_attestation_id": att_id,
        "signature_hmac": sig_hmac,
        "updated_at": now,
    }


async def _auto_approve_delegated_gate(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
    gate_key: str,
    autonomy_mode: str,
    autonomy_attestation_id: str | None,
    summary: str = "",
) -> dict[str, Any]:
    """Record sequential `delegated_approved` status with provenance snapshot & DECISIONS.md entry."""
    from openresearchstudio.studio.projects import append_decision_log, get_head_commit
    from openresearchstudio.studio.provenance import record_provenance_snapshot

    now = _utc_now_iso()
    note = (
        f"Auto-verified sequentially under human standing autonomy policy '{autonomy_mode}'"
        + (f" (attestation {autonomy_attestation_id[:8]})." if autonomy_attestation_id else ".")
    )
    await conn.execute(
        """
        UPDATE gates
        SET status = 'delegated_approved',
            summary = CASE WHEN ? != '' THEN ? ELSE summary END,
            reviewer_note = ?,
            decided_by = 'human-delegated',
            decided_at = ?,
            attestation_id = ?,
            updated_at = ?
        WHERE project_id = ? AND gate_key = ?
        """,
        (summary, summary, note, now, autonomy_attestation_id, now, project_id, gate_key),
    )
    await conn.commit()
    try:
        git_sha = get_head_commit(project_root) if project_root.is_dir() else None
        await record_provenance_snapshot(
            conn,
            snapshot_id=str(uuid.uuid4()),
            project_id=project_id,
            project_root=project_root,
            trigger=f"gate_delegated_approved:{gate_key}",
            git_commit_sha=git_sha,
            note=note,
        )
    except Exception:
        pass
    try:
        await append_decision_log(
            project_root,
            f"Gate `{gate_key}` marked **delegated_approved** under `{autonomy_mode}` policy.",
        )
    except Exception:
        pass
    gates = await get_gates(conn, project_id)
    return next(g for g in gates if g["gate_key"] == gate_key)


async def check_gate_transition(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_slug: str,
    target_stage: str,
    base_url: str = "http://127.0.0.1:8790",
    project_root: Path | None = None,
    auto_satisfy_delegated: bool = True,
) -> dict[str, Any] | None:
    """Enforce sequential intermediate gates (blocking forward & backward-bypass jumps).

    Honors human-authorized standing gate autonomy (`delegated_gates` / `autopilot_to_submission`)
    by sequentially recording `delegated_approved` only when required artifacts are present.
    `gate_5_presubmission` is NEVER auto-approved.
    """
    if target_stage not in STAGE_ORDER:
        raise ValueError(f"Unknown stage {target_stage!r}; expected one of {list(STAGES)}.")

    cur_p = await conn.execute(
        """
        SELECT current_phase, rigor_mode, root_path,
               autonomy_mode, delegated_gates_json, autonomy_attestation_id
        FROM projects WHERE id = ?
        """,
        (project_id,),
    )
    prow = await cur_p.fetchone()
    await cur_p.close()
    if prow is None:
        return None
    pdict = dict(prow)
    current_phase = str(pdict.get("current_phase") or "init")
    rigor_mode = str(pdict.get("rigor_mode") or "standard")
    autonomy_mode = str(pdict.get("autonomy_mode") or "supervised")
    delegated_gates = parse_delegated_gates(pdict.get("delegated_gates_json"), autonomy_mode)
    autonomy_att_id = pdict.get("autonomy_attestation_id")
    root = project_root or Path(str(pdict.get("root_path") or ""))

    tgt_idx = STAGE_ORDER[target_stage]

    # Always check all required gates up through target_stage so rejecting a gate
    # after advancing (e.g., Gate 5 while in submission_bundle) or jumping forward
    # past a rejected earlier gate can never be bypassed.
    stages_to_check = STAGES[0 : tgt_idx + 1]

    exploratory_data_discovery_exc = (
        rigor_mode == "standard"
        and target_stage == "data_discovery"
        and current_phase in {"init", "lit_review", "gap_hypothesis", "data_discovery"}
    )

    ordered_required_gates: list[str] = []
    if not exploratory_data_discovery_exc:
        for st in stages_to_check:
            req_g = required_gate_for_stage(st, rigor_mode)
            if req_g and req_g not in ordered_required_gates:
                ordered_required_gates.append(req_g)

    ordered_required_gates.sort(key=lambda g: GATE_ORDER_INDEX.get(g, 99))

    cur_g = await conn.execute(
        "SELECT gate_key, status, required_artifacts, missing_checks_json FROM gates WHERE project_id = ?",
        (project_id,),
    )
    gate_rows = {str(r["gate_key"]): dict(r) for r in await cur_g.fetchall()}
    await cur_g.close()

    for gate_key in ordered_required_gates:
        grow = gate_rows.get(gate_key)
        status = str(grow["status"]) if grow else "locked"
        if status in SATISFIED_GATE_STATUSES:
            continue

        req_artifacts = json.loads(grow["required_artifacts"] or "[]") if grow else []
        missing_checks = json.loads(grow["missing_checks_json"] or "[]") if grow else []
        missing_artifacts = _check_required_artifacts_present(root, req_artifacts) if root and str(root) else []

        if (
            auto_satisfy_delegated
            and gate_key in delegated_gates
            and gate_key in DELEGABLE_GATES
            and status not in {"rejected", "revision_requested"}
        ):
            if missing_artifacts:
                return {
                    "status": "GATE_REQUIRED",
                    "gate": gate_key,
                    "target_stage": target_stage,
                    "rigor_mode": rigor_mode,
                    "autonomy_mode": autonomy_mode,
                    "delegated_blocked_reason": "missing_required_artifacts",
                    "message": (
                        f"Gate '{gate_key}' is pre-authorized under '{autonomy_mode}', but required "
                        f"artifact(s) are missing: {', '.join(missing_artifacts)}. Create them first "
                        "before advancing."
                    ),
                    "review_url": f"{base_url.rstrip('/')}/projects/{project_slug}/pipeline?gate={gate_key}",
                    "required_artifacts": req_artifacts,
                    "missing_artifacts": missing_artifacts,
                    "missing_checks": missing_checks,
                }
            await _auto_approve_delegated_gate(
                conn,
                project_id=project_id,
                project_root=root,
                gate_key=gate_key,
                autonomy_mode=autonomy_mode,
                autonomy_attestation_id=autonomy_att_id,
            )
            gate_rows[gate_key]["status"] = "delegated_approved"
            continue

        hint_gates = ",".join(
            g for g in ordered_required_gates
            if g in DELEGABLE_GATES and str((gate_rows.get(g) or {}).get("status") or "locked") not in SATISFIED_GATE_STATUSES
        )
        autonomy_hint = (
            "If the user wants autonomous hands-off progress across gates, do NOT retry or bypass. "
            f"Call studio__request_human_action(project_id='{project_slug}', kind='gate_autonomy_grant', "
            f"title='Request autonomy grant for {hint_gates}', "
            f"reason='User requested end-to-end execution; requesting pre-authorization for {hint_gates}.', "
            f"expected_artifact='{hint_gates}') and wait for 1-click approval in Action Inbox."
            if gate_key in DELEGABLE_GATES and hint_gates
            else "Gate 5 (Pre-Submission Sign-Off) cannot be delegated and always requires human review."
        )
        return {
            "status": "GATE_REQUIRED",
            "gate": gate_key,
            "target_stage": target_stage,
            "rigor_mode": rigor_mode,
            "autonomy_mode": autonomy_mode,
            "message": (
                f"Cannot enter '{target_stage}' until '{gate_key}' is signed off, waived, "
                "or pre-authorized by the human in OpenResearchStudio."
            ),
            "review_url": f"{base_url.rstrip('/')}/projects/{project_slug}/pipeline?gate={gate_key}",
            "required_artifacts": req_artifacts,
            "missing_artifacts": missing_artifacts,
            "missing_checks": missing_checks,
            "autonomy_request_hint": autonomy_hint,
        }
    return None


async def require_gate_approved(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_slug: str,
    target_stage: str,
    base_url: str = "http://127.0.0.1:8790",
) -> None:
    """Raise `GateRequiredError` if the required gate is not approved/waived/delegated_approved."""
    block = await check_gate_for_stage(
        conn,
        project_id=project_id,
        project_slug=project_slug,
        target_stage=target_stage,
        base_url=base_url,
    )
    if block is not None:
        raise GateRequiredError(block)


async def maybe_auto_advance_ungated_phase(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    target_phase: str,
) -> str | None:
    """Safely advance `current_phase` forward to `target_phase` iff NO intermediate gate blocks it."""
    if target_phase not in STAGE_ORDER:
        return None
    cur = await conn.execute(
        "SELECT slug, current_phase, rigor_mode FROM projects WHERE id = ?",
        (project_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        return None

    slug = str(row["slug"])
    current_phase = str(row["current_phase"] or "init")
    rigor_mode = str(row["rigor_mode"] or "standard")
    cur_idx = STAGE_ORDER.get(current_phase, 0)
    tgt_idx = STAGE_ORDER[target_phase]
    if tgt_idx <= cur_idx:
        return None

    for stage in STAGES[cur_idx + 1 : tgt_idx + 1]:
        block = await check_gate_for_stage(
            conn,
            project_id=project_id,
            project_slug=slug,
            target_stage=stage,
            current_phase=current_phase,
            rigor_mode=rigor_mode,
        )
        if block is not None:
            return None

    await conn.execute(
        "UPDATE projects SET current_phase = ?, updated_at = ? WHERE id = ?",
        (target_phase, _utc_now_iso(), project_id),
    )
    await conn.commit()
    return target_phase


def _dir_has_real_files(
    directory: Path,
    *,
    ignore_names: set[str],
    ignore_dirs: set[str] | None = None,
    exts: set[str] | None = None,
    max_entries: int = 20,
) -> bool:
    """Fast bounded read-only check for non-placeholder files (max 1 subdir level, never walks data/)."""
    if not directory.is_dir():
        return False
    skip_dirs = {d.lower() for d in (ignore_dirs or set())}
    checked = 0
    subdirs: list[Path] = []
    try:
        for entry in directory.iterdir():
            checked += 1
            if checked > max_entries:
                break
            name = entry.name
            if name.startswith(".") or name in ignore_names:
                continue
            if entry.is_file():
                if exts is None or entry.suffix.lower() in exts:
                    return True
            elif entry.is_dir():
                if name.lower() not in skip_dirs:
                    subdirs.append(entry)
        for sub in subdirs[:5]:
            sub_checked = 0
            for entry in sub.iterdir():
                sub_checked += 1
                if sub_checked > max_entries:
                    break
                name = entry.name
                if name.startswith(".") or name in ignore_names:
                    continue
                if entry.is_file() and (exts is None or entry.suffix.lower() in exts):
                    return True
    except OSError:
        return False
    return False


def detect_phase_artifact_drift(
    project_root: Path,
    current_phase: str,
    *,
    rigor_mode: str = "standard",
    papers_count: int = 0,
    pending_gate: str | None = None,
    gates: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Read-only, bounded check comparing workspace artifacts & gates against `current_phase`."""
    evidence: list[str] = []
    ahead_evidence: list[str] = []
    recorded_idx = STAGE_ORDER.get(current_phase, 0)
    detected_stage = current_phase if current_phase in STAGE_ORDER else "init"
    detected_idx = recorded_idx

    def _bump(stage: str, reason: str) -> None:
        nonlocal detected_stage, detected_idx
        evidence.append(reason)
        s_idx = STAGE_ORDER.get(stage, 0)
        if s_idx > recorded_idx:
            ahead_evidence.append(reason)
        if s_idx > detected_idx:
            detected_idx = s_idx
            detected_stage = stage

    # 1. lit_review
    if papers_count > 0:
        _bump("lit_review", f"{papers_count} saved papers")
    elif (project_root / "literature" / "gap_map.md").is_file():
        _bump("lit_review", "literature/gap_map.md")
    elif (project_root / "literature" / "search_log.md").is_file():
        _bump("lit_review", "literature/search_log.md")

    # 2. gap_hypothesis
    if (project_root / "protocol" / "hypotheses.md").is_file():
        _bump("gap_hypothesis", "protocol/hypotheses.md")
    elif pending_gate == "gate_1_direction":
        _bump("gap_hypothesis", "gate_1_direction pending")

    # 3. data_discovery
    if (project_root / "protocol" / "preregistration.md").is_file():
        _bump("data_discovery", "protocol/preregistration.md")
    elif (project_root / "protocol" / "pilot_report_card.json").is_file():
        _bump("data_discovery", "protocol/pilot_report_card.json")
    elif (project_root / "protocol" / "dataset_verification.md").is_file():
        _bump("data_discovery", "protocol/dataset_verification.md")
    elif pending_gate == "gate_2_data_prereg":
        _bump("data_discovery", "gate_2_data_prereg pending")

    # 4. full_analysis
    if _dir_has_real_files(
        project_root / "results",
        ignore_names={".gitkeep", "README.md", "readme.md"},
    ):
        _bump("full_analysis", "results/ artifacts")
    elif pending_gate == "gate_3_analysis_lock":
        _bump("full_analysis", "gate_3_analysis_lock pending")

    # 5. journal_match
    if (project_root / "protocol" / "journal_selection.yaml").is_file():
        _bump("journal_match", "protocol/journal_selection.yaml")
    elif pending_gate == "gate_4_journal":
        _bump("journal_match", "gate_4_journal pending")

    # 6. drafting (ignore journal template uploads!)
    if _dir_has_real_files(
        project_root / "manuscript",
        ignore_names={".gitkeep", "README.md", "readme.md", "references.bib"},
        ignore_dirs={"template", "templates"},
        exts={".md", ".tex", ".docx", ".pdf"},
    ):
        _bump("drafting", "manuscript/ draft")
    elif pending_gate == "gate_5_presubmission":
        _bump("drafting", "gate_5_presubmission pending")

    # 7. peer_review
    if _dir_has_real_files(
        project_root / "reviews",
        ignore_names={".gitkeep", "README.md", "readme.md"},
    ):
        _bump("peer_review", "reviews/ artifacts")

    # 8. submission_bundle
    if _dir_has_real_files(
        project_root / "submission",
        ignore_names={".gitkeep", "README.md", "readme.md"},
        exts={".zip"},
    ) or _dir_has_real_files(
        project_root / "submission_bundle",
        ignore_names={".gitkeep", "README.md", "readme.md"},
    ):
        _bump("submission_bundle", "submission bundle artifacts")

    out_of_sync = detected_idx > recorded_idx

    bypassed_gates: list[str] = []
    if out_of_sync:
        gate_status_by_key = {
            str(g.get("gate_key")): str(g.get("status") or "locked")
            for g in (gates or [])
        }
        gate_unlock_idx = {
            str(g["gate_key"]): STAGE_ORDER.get(str(g["unlocks_stage"]), 99)
            for g in GATES
        }
        seen_gates: set[str] = set()
        for stage in STAGES[recorded_idx + 1 : detected_idx + 1]:
            # In standard mode, exploratory data_discovery before G1 is allowed and not a bypass.
            if rigor_mode == "standard" and stage == "study_and_protocol_design" and detected_stage == "data_discovery":
                continue
            req_gate = required_gate_for_stage(stage, rigor_mode)
            if not req_gate or req_gate in seen_gates:
                continue
            status = gate_status_by_key.get(req_gate, "locked")
            if status in SATISFIED_GATE_STATUSES:
                continue
            # Flag pending gates too if workspace artifacts moved strictly past what that gate unlocks.
            if status == "pending" and detected_idx < gate_unlock_idx.get(req_gate, 99):
                continue
            seen_gates.add(req_gate)
            bypassed_gates.append(req_gate)

    summary = ""
    if out_of_sync:
        ev_source = ahead_evidence if ahead_evidence else evidence[-4:]
        ev_str = ", ".join(ev_source[:4])
        if bypassed_gates:
            summary = (
                f"Workspace artifacts ({ev_str}) are ahead of recorded phase "
                f"'{current_phase}' while {', '.join(bypassed_gates)} remain unsatisfied."
            )
        else:
            summary = (
                f"Workspace activity ({ev_str}) is at '{detected_stage}', "
                f"ahead of recorded phase '{current_phase}'."
            )

    return {
        "out_of_sync": out_of_sync,
        "recorded_phase": current_phase,
        "detected_stage": detected_stage if out_of_sync else current_phase,
        "evidence": evidence,
        "ahead_evidence": ahead_evidence,
        "bypassed_gates": bypassed_gates,
        "summary": summary,
    }


async def revoke_delegated_gates(
    conn: aiosqlite.Connection,
    project_id: str,
    gate_keys: list[str] | set[str],
) -> list[str]:
    """Remove ``gate_keys`` from a project's standing delegation policy.

    Downgrades ``autopilot_to_submission`` to ``delegated_gates`` with the
    remaining delegable gates (or ``supervised`` if none remain) so standing
    autonomy cannot immediately overwrite a human rejection or pivot reopen.
    """
    revoke_set = {str(g) for g in gate_keys if str(g) in DELEGABLE_GATES}
    if not revoke_set:
        return []
    cur = await conn.execute(
        "SELECT autonomy_mode, delegated_gates_json FROM projects WHERE id = ?",
        (project_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        return []
    cur_mode = str(row["autonomy_mode"] or "supervised")
    cur_delegated = parse_delegated_gates(row["delegated_gates_json"], cur_mode)
    removed = [g for g in cur_delegated if g in revoke_set]
    if not removed and cur_mode != "autopilot_to_submission":
        return []
    remaining = [g for g in cur_delegated if g not in revoke_set]
    next_mode = "delegated_gates" if remaining else "supervised"
    now = _utc_now_iso()
    await conn.execute(
        "UPDATE projects SET autonomy_mode = ?, delegated_gates_json = ?, updated_at = ? WHERE id = ?",
        (next_mode, json.dumps(remaining), now, project_id),
    )
    await conn.commit()
    return removed


async def compute_project_phase_drift(
    conn: aiosqlite.Connection,
    project: dict[str, Any],
    *,
    ack_row: dict[str, Any] | None = None,
    ack_loaded: bool = False,
    gates: list[dict[str, Any]] | None = None,
    papers_count: int | None = None,
) -> dict[str, Any]:
    """Shared canonical phase/gate drift computation with acknowledgement state."""
    from openresearchstudio.studio.alerts import attach_drift_ack_state, list_alert_acknowledgements

    pid = str(project["id"])
    rp_raw = str(project.get("root_path") or "").strip()
    if not rp_raw or not Path(rp_raw).is_dir():
        phase = str(project.get("current_phase") or "init")
        return {
            "out_of_sync": False,
            "recorded_phase": phase,
            "detected_stage": phase,
            "evidence": [],
            "ahead_evidence": [],
            "bypassed_gates": [],
            "summary": "",
            "fingerprint": "",
            "acknowledged": False,
            "acknowledged_at": None,
            "acknowledged_note": "",
        }
    gates_list = gates if gates is not None else await get_gates(conn, pid)
    pending_g = next((g["gate_key"] for g in gates_list if g.get("status") == "pending"), None)
    if papers_count is None:
        papers_cnt = 0
        try:
            cp = await conn.execute(
                "SELECT COUNT(*) AS cnt FROM project_papers WHERE project_id = ?",
                (pid,),
            )
            prow = await cp.fetchone()
            papers_cnt = int(prow["cnt"]) if prow else 0
            await cp.close()
        except Exception:
            papers_cnt = 0
    else:
        papers_cnt = papers_count
    raw_drift = detect_phase_artifact_drift(
        Path(rp_raw),
        str(project.get("current_phase") or "init"),
        rigor_mode=str(project.get("rigor_mode") or "standard"),
        papers_count=papers_cnt,
        pending_gate=pending_g,
        gates=gates_list,
    )
    if ack_row is None and not ack_loaded:
        acks = await list_alert_acknowledgements(conn, "phase_drift")
        ack_row = acks.get(("phase_drift", pid))
    return attach_drift_ack_state(raw_drift, ack_row)


async def request_gate_review(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    gate_key: str,
    summary: str,
    missing_checks: list[str] | None = None,
    brief_path: str = "",
    force: bool = False,
    enforce_order: bool = False,
    project_root: Path | None = None,
) -> dict[str, Any]:
    """Transition a gate to `pending` (or `delegated_approved` if pre-authorized & complete)."""
    if gate_key not in VALID_GATE_KEYS:
        raise ValueError(f"Unknown gate_key: {gate_key!r}")
    cur = await conn.execute(
        "SELECT status FROM gates WHERE project_id = ? AND gate_key = ?",
        (project_id, gate_key),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is not None and row["status"] in SATISFIED_GATE_STATUSES and not force:
        gates = await get_gates(conn, project_id)
        return next(g for g in gates if g["gate_key"] == gate_key)

    cur_p = await conn.execute(
        "SELECT rigor_mode, root_path, autonomy_mode, delegated_gates_json, autonomy_attestation_id FROM projects WHERE id = ?",
        (project_id,),
    )
    prow = await cur_p.fetchone()
    await cur_p.close()
    pdict = dict(prow) if prow else {}
    rigor_mode = str(pdict.get("rigor_mode") or "standard")
    autonomy_mode = str(pdict.get("autonomy_mode") or "supervised")
    delegated_gates = parse_delegated_gates(pdict.get("delegated_gates_json"), autonomy_mode)
    att_id = pdict.get("autonomy_attestation_id")
    root = project_root or (Path(str(pdict["root_path"])) if pdict.get("root_path") else None)

    # Enforce sequential gate ordering when requested (always enabled for MCP tool callers).
    if enforce_order and not force:
        target_idx = GATE_ORDER_INDEX.get(gate_key, 0)
        if target_idx > 0:
            all_gates = {g["gate_key"]: g for g in await get_gates(conn, project_id)}
            # In exploratory mode only G3 precedes G5.
            for prev_key in GATE_ORDER_LIST[:target_idx]:
                if rigor_mode == "exploratory" and prev_key not in {"gate_3_analysis_lock", "gate_5_presubmission"}:
                    continue
                if rigor_mode == "standard" and gate_key == "gate_5_presubmission" and prev_key == "gate_4_journal":
                    continue
                prev_status = str((all_gates.get(prev_key) or {}).get("status") or "locked")
                if prev_status not in SATISFIED_GATE_STATUSES and prev_status != "pending":
                    raise ValueError(
                        f"Cannot request '{gate_key}' out of order while prior gate '{prev_key}' is '{prev_status}'. "
                        "Complete and submit earlier gates sequentially first."
                    )

    clean_brief = (brief_path or "").strip().lstrip("/")
    now = _utc_now_iso()

    # Fetch current gate status & check if all required prior gates are satisfied
    # (never auto-approve out of order while a prior gate is merely pending,
    # and never auto-approve over an explicit human rejection/revision_requested).
    all_gates_for_auto = {g["gate_key"]: g for g in await get_gates(conn, project_id)}
    cur_gate_status = str((all_gates_for_auto.get(gate_key) or {}).get("status") or "locked")
    target_idx_auto = GATE_ORDER_INDEX.get(gate_key, 0)
    prior_satisfied = True
    for prev_key in GATE_ORDER_LIST[:target_idx_auto]:
        if rigor_mode == "exploratory" and prev_key not in {"gate_3_analysis_lock", "gate_5_presubmission"}:
            continue
        if rigor_mode == "standard" and gate_key == "gate_5_presubmission" and prev_key == "gate_4_journal":
            continue
        if str((all_gates_for_auto.get(prev_key) or {}).get("status") or "locked") not in SATISFIED_GATE_STATUSES:
            prior_satisfied = False
            break

    # Check if this gate is pre-authorized under the human's standing autonomy policy.
    if (
        gate_key in delegated_gates
        and gate_key in DELEGABLE_GATES
        and root is not None
        and prior_satisfied
        and cur_gate_status not in {"rejected", "revision_requested"}
    ):
        meta = next((g for g in GATES if g["gate_key"] == gate_key), None)
        req_arts = list(meta["required_artifacts"]) if meta else []
        missing_arts = _check_required_artifacts_present(root, req_arts)
        if not missing_arts and not missing_checks:
            approved = await _auto_approve_delegated_gate(
                conn,
                project_id=project_id,
                project_root=root,
                gate_key=gate_key,
                autonomy_mode=autonomy_mode,
                autonomy_attestation_id=att_id,
                summary=summary,
            )
            if clean_brief:
                await conn.execute(
                    "UPDATE gates SET brief_path = ?, updated_at = ? WHERE project_id = ? AND gate_key = ?",
                    (clean_brief, now, project_id, gate_key),
                )
                await conn.commit()
            if meta and meta.get("unlocks_stage"):
                await maybe_auto_advance_ungated_phase(conn, project_id=project_id, target_phase=str(meta["unlocks_stage"]))
            gates = await get_gates(conn, project_id)
            return next((g for g in gates if g["gate_key"] == gate_key), approved)

    await conn.execute(
        """
        UPDATE gates
        SET status = 'pending', summary = ?, missing_checks_json = ?, brief_path = ?, updated_at = ?
        WHERE project_id = ? AND gate_key = ?
        """,
        (summary, json.dumps(missing_checks or []), clean_brief, now, project_id, gate_key),
    )
    await conn.commit()
    preceding = GATE_PRECEDING_STAGE.get(gate_key)
    if preceding:
        await maybe_auto_advance_ungated_phase(conn, project_id=project_id, target_phase=preceding)
    gates = await get_gates(conn, project_id)
    return next(g for g in gates if g["gate_key"] == gate_key)


async def propose_study_pivot(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    revision_type: str,
    impact_class: str,
    title: str,
    rationale: str,
    options: list[dict[str, Any]],
    prior_git_commit: str | None = None,
) -> dict[str, Any]:
    """Record a mid-study pivot proposal in `protocol_revisions` WITHOUT mutating gates yet.

    Gates are only reopened once a human explicitly approves the pivot via `decide_study_pivot()`.
    Impact classes (canonical):
    - Class A (Major): primary hypothesis / endpoint / cohort redesign (reopens G1 + G2 on approval)
    - Class B (Methodological): feature / model / sample / protocol adjustment (reopens G2 on approval)
    - Class C (Minor): wording / metadata / formatting change (reopens 0 gates)
    """
    canon_ic = _normalize_impact_class(impact_class)
    rev_id = str(uuid.uuid4())
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO protocol_revisions (
            id, project_id, revision_type, impact_class, title, rationale,
            options_json, prior_git_commit, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)
        """,
        (
            rev_id,
            project_id,
            revision_type,
            canon_ic,
            title,
            rationale,
            json.dumps(options),
            prior_git_commit,
            now,
        ),
    )
    await conn.commit()
    return {
        "id": rev_id,
        "project_id": project_id,
        "revision_type": revision_type,
        "impact_class": canon_ic,
        "title": title,
        "rationale": rationale,
        "options": options,
        "prior_git_commit": prior_git_commit,
        "status": "proposed",
        "created_at": now,
    }


async def decide_study_pivot(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    revision_id: str,
    decision: str,
    chosen_option: str = "",
    actor: str = "human",
    project_root: Path | None = None,
) -> dict[str, Any]:
    """Approve or reject a proposed pivot; reopen impacted & active downstream gates and roll back phase."""
    if decision not in {"approved", "rejected"}:
        raise ValueError(f"Invalid pivot decision {decision!r}; expected 'approved' or 'rejected'.")
    cur = await conn.execute(
        "SELECT * FROM protocol_revisions WHERE id = ? AND project_id = ?",
        (revision_id, project_id),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Pivot revision not found: {revision_id!r}")
    rev = dict(row)
    if str(rev.get("status") or "") != "proposed":
        raise ValueError(
            f"Pivot revision {revision_id!r} has already been decided (status={rev.get('status')!r})."
        )
    now = _utc_now_iso()
    await conn.execute(
        """
        UPDATE protocol_revisions
        SET status = ?, chosen_option = ?, decided_at = ?
        WHERE id = ? AND project_id = ?
        """,
        (decision, chosen_option.strip(), now, revision_id, project_id),
    )
    reopened_gates: list[str] = []
    rolled_back_to: str | None = None
    cur_p = await conn.execute("SELECT current_phase, root_path FROM projects WHERE id = ?", (project_id,))
    prow = await cur_p.fetchone()
    await cur_p.close()
    cur_phase = str(prow["current_phase"] or "init") if prow else "init"
    resolved_root = project_root or (Path(str(prow["root_path"])) if prow and prow["root_path"] else None)

    if decision == "approved":
        rtype = str(rev.get("revision_type") or "")
        ic = _normalize_impact_class(str(rev.get("impact_class") or "Class C"))
        title = str(rev.get("title") or "")
        base_reopen: list[str] = []
        target_status = "revision_requested"
        if rtype == "journal_migration":
            base_reopen = ["gate_4_journal"]
            target_status = "pending"
        elif ic == "Class A":
            base_reopen = ["gate_1_direction", "gate_2_data_prereg"]
        elif ic == "Class B":
            base_reopen = ["gate_2_data_prereg"]

        if base_reopen:
            note_text = (
                f"Re-opened by approved journal migration: {title}"
                if rtype == "journal_migration"
                else f"Re-opened by approved {ic} pivot: {title}"
            )
            placeholders = ",".join("?" for _ in base_reopen)
            await conn.execute(
                f"UPDATE gates SET status = ?, reviewer_note = ?, updated_at = ? WHERE project_id = ? AND gate_key IN ({placeholders})",
                (target_status, note_text, now, project_id, *base_reopen),
            )
            reopened_gates = list(base_reopen)

            # Also reopen any downstream gates that were already satisfied or pending
            # (leaving untouched gates that remain 'locked').
            earliest_idx = min(GATE_ORDER_INDEX[g] for g in base_reopen if g in GATE_ORDER_INDEX)
            downstream_keys = [g for g in GATE_ORDER_LIST[earliest_idx + 1 :] if g not in base_reopen]
            if downstream_keys:
                ds_placeholders = ",".join("?" for _ in downstream_keys)
                cur_ds = await conn.execute(
                    f"SELECT gate_key FROM gates WHERE project_id = ? AND gate_key IN ({ds_placeholders}) AND status IN ('approved', 'waived', 'delegated_approved', 'pending')",
                    (project_id, *downstream_keys),
                )
                to_reopen_ds = [str(r["gate_key"]) for r in await cur_ds.fetchall()]
                await cur_ds.close()
                if to_reopen_ds:
                    rph = ",".join("?" for _ in to_reopen_ds)
                    await conn.execute(
                        f"UPDATE gates SET status = 'revision_requested', reviewer_note = ?, updated_at = ? WHERE project_id = ? AND gate_key IN ({rph})",
                        (f"Downstream gate reopened by approved {ic} pivot: {title}", now, project_id, *to_reopen_ds),
                    )
                    reopened_gates.extend(to_reopen_ds)

            # Roll back current_phase if it moved past the earliest reopened gate's preceding stage.
            earliest_gate = GATE_ORDER_LIST[earliest_idx]
            rollback_stage = GATE_PRECEDING_STAGE.get(earliest_gate)
            if rollback_stage and STAGE_ORDER.get(cur_phase, 0) > STAGE_ORDER.get(rollback_stage, 0):
                await conn.execute(
                    "UPDATE projects SET current_phase = ?, updated_at = ? WHERE id = ?",
                    (rollback_stage, now, project_id),
                )
                rolled_back_to = rollback_stage

    await conn.commit()
    if reopened_gates:
        await revoke_delegated_gates(conn, project_id, reopened_gates)
        from openresearchstudio.studio.alerts import restore_alert

        await restore_alert(conn, alert_kind="phase_drift", entity_id=project_id)
    if resolved_root is not None and resolved_root.is_dir():
        try:
            from openresearchstudio.studio.projects import append_revision_log

            await append_revision_log(
                resolved_root,
                f"Pivot `{rev.get('title')}` ({rev.get('impact_class')}) **{decision}** by `{actor}`"
                + (f" — option `{chosen_option.strip()}`" if chosen_option.strip() else "")
                + (f"; reopened gates: {', '.join(reopened_gates)}" if reopened_gates else "; no gates reopened")
                + (f"; rolled back phase to `{rolled_back_to}`" if rolled_back_to else "")
                + ".",
            )
        except Exception:
            pass

    return {
        "id": revision_id,
        "project_id": project_id,
        "status": decision,
        "chosen_option": chosen_option.strip(),
        "reopened_gates": reopened_gates,
        "rolled_back_to_phase": rolled_back_to,
        "decided_by": actor,
        "decided_at": now,
        "impact_class": rev.get("impact_class"),
        "title": rev.get("title"),
    }


async def build_next_hint(conn: aiosqlite.Connection, project_id: str) -> dict[str, Any]:
    """Build the compact `_next_hint` envelope appended to every Studio MCP response."""
    cur = await conn.execute(
        "SELECT current_phase, workflow_status, domain_pack, secondary_domain_packs_json, rigor_mode, autonomy_mode, delegated_gates_json, root_path FROM projects WHERE id = ?",
        (project_id,),
    )
    proj = await cur.fetchone()
    await cur.close()
    if proj is None:
        return {}

    from openresearchstudio.studio.domain_inference import parse_secondary_domain_packs

    proj_d = dict(proj)
    phase = str(proj_d["current_phase"])
    status = str(proj_d["workflow_status"])
    domain_pack = str(proj_d.get("domain_pack") or "biomedical-engineering")
    secondary_packs = parse_secondary_domain_packs(
        proj_d.get("secondary_domain_packs_json"),
        primary=domain_pack,
    )
    rigor_mode = str(proj_d.get("rigor_mode") or "standard")
    autonomy_mode = str(proj_d.get("autonomy_mode") or "supervised")
    delegated_gates = parse_delegated_gates(proj_d.get("delegated_gates_json"), autonomy_mode)

    cur = await conn.execute(
        """
        SELECT gate_key, status FROM gates
        WHERE project_id = ? AND status IN ('pending', 'revision_requested', 'rejected')
        ORDER BY CASE status WHEN 'revision_requested' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, gate_key ASC
        LIMIT 1
        """,
        (project_id,),
    )
    pending_row = await cur.fetchone()
    await cur.close()

    cur = await conn.execute(
        "SELECT COUNT(*) AS cnt FROM comments WHERE project_id = ? AND status = 'open'",
        (project_id,),
    )
    c_row = await cur.fetchone()
    await cur.close()

    open_human_requests_count = 0
    open_paywall_count = 0
    open_templates_count = 0
    papers_count = 0
    memory_entries_count = 0
    recently_fulfilled: list[dict[str, Any]] = []
    try:
        cur_hr = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM human_requests WHERE status = 'open' AND (project_id = ? OR project_id IS NULL)",
            (project_id,),
        )
        hr_row = await cur_hr.fetchone()
        open_human_requests_count = int(hr_row["cnt"]) if hr_row else 0
        await cur_hr.close()

        cur_rf = await conn.execute(
            """
            SELECT id, kind, title, response_text, response_artifact, resolved_at
            FROM human_requests
            WHERE status = 'fulfilled' AND (project_id = ? OR project_id IS NULL)
            ORDER BY resolved_at DESC
            LIMIT 3
            """,
            (project_id,),
        )
        recently_fulfilled = [dict(r) for r in await cur_rf.fetchall()]
        await cur_rf.close()
    except Exception:
        pass

    try:
        cur_pw = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM paywall_queue WHERE project_id = ? AND status IN ('queued', 'opened')",
            (project_id,),
        )
        pw_row = await cur_pw.fetchone()
        open_paywall_count = int(pw_row["cnt"]) if pw_row else 0
        await cur_pw.close()
    except Exception:
        pass

    try:
        cur_tp = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM template_queue WHERE project_id = ? AND status = 'queued'",
            (project_id,),
        )
        tp_row = await cur_tp.fetchone()
        open_templates_count = int(tp_row["cnt"]) if tp_row else 0
        await cur_tp.close()
    except Exception:
        pass

    try:
        cur_pp = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM project_papers WHERE project_id = ?",
            (project_id,),
        )
        pp_row = await cur_pp.fetchone()
        papers_count = int(pp_row["cnt"]) if pp_row else 0
        await cur_pp.close()
    except Exception:
        pass

    try:
        cur_mc = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM memory_entries WHERE status = 'active' AND (scope = 'lab' OR project_id = ?)",
            (project_id,),
        )
        mc_row = await cur_mc.fetchone()
        memory_entries_count = int(mc_row["cnt"]) if mc_row else 0
        await cur_mc.close()
    except Exception:
        pass

    cur = await conn.execute(
        """
        SELECT id, category, title, applies_when
        FROM memory_entries
        WHERE status = 'active'
          AND (scope = 'lab' OR project_id = ?)
        ORDER BY updated_at DESC
        LIMIT 5
        """,
        (project_id,),
    )
    mem_rows = await cur.fetchall()
    await cur.close()

    nudges: list[str] = []
    if open_human_requests_count > 0:
        nudges.append(
            f"{open_human_requests_count} open human Action Inbox request(s); inspect via studio__list_human_requests — if the user already completed or answered any item in chat, call studio__resolve_human_request immediately to keep Action Inbox synced (never for gate_autonomy_grant or credential_or_secret; share the Action Inbox link instead)."
        )
    if open_paywall_count > 0:
        nudges.append(
            f"{open_paywall_count} open paywall_queue item(s); review via studio__get_paywall_batch and clear fulfilled or superseded entries with studio__resolve_paywalled_papers."
        )
    if phase in {"lit_review", "gap_hypothesis"} and papers_count < 50:
        nudges.append(
            f"Only {papers_count} paper(s) saved in library; load ors:comprehensive-literature-review and screen >=50-100+ unique papers with paginated multi-source sweeps before Gate 1."
        )
    if phase in {"data_discovery", "live_data_collection"}:
        nudges.append(
            "Independently verify files, unique subject IDs, labels, duplicates, sentinels, and units into protocol/dataset_verification.md before Gate 2 or modeling (ors:dataset-independent-verification)."
        )
    if memory_entries_count == 0:
        nudges.append(
            "No active Second-Brain memory entries for this project yet; call studio__memory_search at start and studio__memory_record to capture reusable decisions or pitfalls."
        )

    gates_list = await get_gates(conn, project_id)
    pending_gate_key = pending_row["gate_key"] if pending_row else None
    phase_drift = detect_phase_artifact_drift(
        Path(str(proj["root_path"])),
        phase,
        rigor_mode=rigor_mode,
        papers_count=papers_count,
        pending_gate=pending_gate_key,
        gates=gates_list,
    )
    if phase_drift["out_of_sync"]:
        ev_str = ", ".join(phase_drift["evidence"][:4])
        if phase_drift["bypassed_gates"]:
            nudges.append(
                f"Workspace artifacts ({ev_str}) are ahead of recorded phase '{phase}' while gate(s) "
                f"{', '.join(phase_drift['bypassed_gates'])} are locked. Route edits through Studio MCP, "
                "submit completed milestones via studio__request_gate_review, and wait for human sign-off."
            )
        else:
            nudges.append(
                f"Workspace activity ({ev_str}) is ahead of recorded phase '{phase}'. "
                f"Call studio__advance_phase(target_phase='{phase_drift['detected_stage']}') to keep Studio synced."
            )

    return {
        "current_phase": phase,
        "rigor_mode": rigor_mode,
        "autonomy_mode": autonomy_mode,
        "delegated_gates": delegated_gates,
        "status": status,
        "pending_human_gate": pending_gate_key,
        "pending_human_gate_status": pending_row["status"] if pending_row else None,
        "open_comments_count": int(c_row["cnt"]) if c_row else 0,
        "open_human_requests_count": open_human_requests_count,
        "open_paywall_count": open_paywall_count,
        "open_templates_count": open_templates_count,
        "papers_count": papers_count,
        "memory_entries_count": memory_entries_count,
        "recently_fulfilled_human_requests": recently_fulfilled,
        "domain_pack": domain_pack,
        "secondary_domain_packs": secondary_packs,
        "recommended_skills": get_stage_skills(phase, domain_pack, secondary_domain_packs=secondary_packs),
        "active_memory_lessons": [
            {
                "id": r["id"],
                "category": r["category"],
                "title": r["title"],
                "applies_when": r["applies_when"],
            }
            for r in mem_rows
        ],
        "nudges": nudges,
        "phase_drift": phase_drift,
        "allowed_next_actions": STAGE_ALLOWED_NEXT_ACTIONS.get(phase, ["project_overview"]),
    }
