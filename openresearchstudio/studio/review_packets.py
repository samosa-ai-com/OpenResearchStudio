"""Independent 3-persona read-only peer-review packet generator & report store."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

import aiosqlite

DEFAULT_REVIEWER_ROLES: tuple[dict[str, str], ...] = (
    {
        "role": "clinical_associate_editor",
        "title": "Domain / Clinical Associate Editor",
        "focus": (
            "Evaluate clinical/scientific significance, scope fit for target journal, novelty, "
            "breadth and fairness of literature review (inspect literature/search_log.md and gap_map.md "
            "for multi-angle coverage, competing baselines, and negative/contradictory studies), "
            "honesty of limitations, demographics/ethics statements, and clarity for readers."
        ),
    },
    {
        "role": "statistical_methods_reviewer",
        "title": "Statistical & Methods Reviewer",
        "focus": (
            "Audit train/test leakage, CV splits (GroupKFold/LOSO), sample size/power, "
            "multiple-comparison corrections, signal-processing math, uncertainty caveats, "
            "independent dataset verification (inspect protocol/dataset_verification.md for raw "
            "counts vs. unique subjects, duplicates, label conflicts, missingness/sentinels, and "
            "discrepancies against READMEs/prior papers), and method/parameter provenance (flag any "
            "uncited analytical method, unexplained 'magic-number' threshold/hyperparameter, or "
            "novel/adapted method lacking a clear scientific rationale and sensitivity/ablation check)."
        ),
    },
    {
        "role": "forensic_numerical_citation_auditor",
        "title": "Forensic Numerical, Citation & Leakage Auditor",
        "focus": (
            "Verify every reported number matches results/*.csv|json, every \\cite{}/[@key] exists in "
            "the project paper library (SQLite) / references.bib / verified_*.json, check that core "
            "claims about prior studies were verified against full-text PDFs (has_fulltext=True via "
            "studio__query_literature_cache(..., include_fulltext=True)) rather than abstracts alone, "
            "flag any retracted/unverified citations or open paywall_queue gaps, confirm zero "
            "PHI/confidential leaks, and verify journal format compliance."
        ),
    },
)

ALWAYS_ACCEPTED_REVIEWER_ROLES: frozenset[str] = frozenset(
    {
        "statistical_methods_reviewer",
        "reproducibility_skeptic",
        "forensic_numerical_citation_auditor",
        "clinical_associate_editor",
        "domain_associate_editor",
        "proof_and_rigor_reviewer",
    }
)


def get_reviewer_roles_for_domain(domain_pack: str | None) -> tuple[dict[str, str], ...]:
    """Return domain-tailored peer-review personas (no clinical titles on pure Math/CS papers)."""
    dp = (domain_pack or "").strip().lower()
    if any(tok in dp for tok in ("math", "statistic", "algebra", "topology", "geometry", "combinator")):
        return (
            {
                "role": "domain_associate_editor",
                "title": "Mathematics / Theoretical Associate Editor",
                "focus": (
                    "Evaluate mathematical novelty, theorem significance, target-journal scope fit, "
                    "positioning relative to prior theorems and bounds (inspect literature/search_log.md "
                    "and gap_map.md), clarity of definitions/notation, and completeness of limitations "
                    "and open problems."
                ),
            },
            {
                "role": "proof_and_rigor_reviewer",
                "title": "Proof, Formal Rigor & Counterexample Reviewer",
                "focus": (
                    "Verify every lemma, proposition, and theorem step-by-step for hidden assumptions, "
                    "quantifier swaps, boundary/degenerate cases, off-by-one errors, constructiveness "
                    "claims, and potential counterexamples."
                ),
            },
            {
                "role": "statistical_methods_reviewer",
                "title": "Combinatorial / Quantitative Methods Reviewer",
                "focus": (
                    "Audit constructions, asymptotic bounds, exact/symbolic computations, algorithmic "
                    "complexity arguments, parameter justification, and sensitivity/verification scripts "
                    "supporting computational claims."
                ),
            },
            {
                "role": "reproducibility_skeptic",
                "title": "Computation & Reproducibility Auditor",
                "focus": (
                    "Verify every reported numerical table/constant matches results/*.csv|json and "
                    "committed scripts, every \\cite{}/[@key] exists in references.bib / project library "
                    "(full-text verified where claims depend on details), zero retracted/unverified citations, "
                    "and complete reproducibility instructions."
                ),
            },
        )
    if any(tok in dp for tok in ("computer-science", "machine-learning", "ai", "software", "systems")):
        return (
            {
                "role": "domain_associate_editor",
                "title": "CS / ML Systems & Theory Associate Editor",
                "focus": (
                    "Evaluate algorithmic/systems novelty, target-venue fit, baseline fairness and breadth "
                    "(inspect literature/search_log.md and gap_map.md), threat/limitation honesty, and "
                    "clarity of claims."
                ),
            },
            {
                "role": "statistical_methods_reviewer",
                "title": "Experimental Rigor & Leakage Reviewer",
                "focus": (
                    "Audit train/validation/test separation, data leakage, hyperparameter tuning hygiene, "
                    "compute fairness across baselines, error bars/seeds, statistical significance, "
                    "ablations, and independent dataset verification (protocol/dataset_verification.md)."
                ),
            },
            {
                "role": "reproducibility_skeptic",
                "title": "Reproducibility & Citation Auditor",
                "focus": (
                    "Verify every table/figure value matches results/*.csv|json, every citation exists "
                    "in references.bib / project library (full-text checked for key claims), no retracted "
                    "references or leaked secrets/paths, and runnable reproduction recipe."
                ),
            },
        )
    if not dp or any(tok in dp for tok in ("biomed", "clinical", "neuro", "medic", "bioinfo", "health", "pharma", "life")):
        return DEFAULT_REVIEWER_ROLES
    readable = dp.replace("-", " ").replace("_", " ").title()
    return (
        {
            "role": "domain_associate_editor",
            "title": f"{readable} Associate Editor",
            "focus": (
                f"Evaluate scientific significance in {readable}, target-journal fit, novelty, "
                "breadth and fairness of literature review (inspect literature/search_log.md and gap_map.md), "
                "honesty of limitations, and clarity for readers."
            ),
        },
        {
            "role": "statistical_methods_reviewer",
            "title": "Quantitative & Methodological Reviewer",
            "focus": (
                "Audit experimental design, controls, baselines, uncertainty quantification, assumptions, "
                "method/parameter justification, sensitivity analyses, and independent verification of "
                "input datasets (protocol/dataset_verification.md)."
            ),
        },
        {
            "role": "reproducibility_skeptic",
            "title": "Reproducibility & Integrity Skeptic",
            "focus": (
                "Verify every reported number matches results/*.csv|json, every \\cite{}/[@key] exists "
                "in references.bib / project paper library, confirm claims were verified against full text "
                "where available, flag retracted/unverified citations, and verify zero secret/PHI leaks."
            ),
        },
    )


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def create_review_packet(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_slug: str,
    mcp_url: str,
    domain_pack: str | None = None,
    reviewer_tokens: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Generate a new peer-review round packet with domain-tailored read-only prompts."""
    cur = await conn.execute(
        "SELECT COALESCE(MAX(round_num), 0) AS r FROM review_packets WHERE project_id = ?",
        (project_id,),
    )
    r_row = await cur.fetchone()
    next_round = int(r_row["r"] if r_row else 0) + 1
    await cur.close()

    packet_id = str(uuid.uuid4())
    now = _utc_now_iso()
    roles_spec = get_reviewer_roles_for_domain(domain_pack)
    roles_payload: list[dict[str, Any]] = []
    for spec in roles_spec:
        role = spec["role"]
        tok_hint = (reviewer_tokens or {}).get(role, "<MINT_REVIEWER_TOKEN_IN_ACCESS_PAGE>")
        prompt = (
            f"You are acting as **{spec['title']}** for OpenResearchStudio project `{project_slug}` "
            f"(Review Round {next_round}, Packet ID `{packet_id}`).\n\n"
            f"Connect to MCP: `{mcp_url}` with your read-only `reviewer` Bearer token (`{tok_hint}`).\n"
            f"Task: {spec['focus']}\n"
            "Rules:\n"
            "- Start with `studio__project_overview` (or read `.ors/manifest.json`) for instant structured context.\n"
            "- Read artifacts using `studio__list_artifacts`, `studio__read_artifact`, and `studio__query_literature_cache`.\n"
            "- Submit your structured verdict (`accept`, `minor_revision`, `major_revision`, or `reject`) "
            "and itemized findings via `studio__submit_review_report`.\n"
            "- You cannot modify manuscript files or approve gates."
        )
        roles_payload.append({**spec, "prompt": prompt})

    await conn.execute(
        """
        INSERT INTO review_packets (id, project_id, round_num, status, roles_json, created_at)
        VALUES (?, ?, ?, 'open', ?, ?)
        """,
        (packet_id, project_id, next_round, json.dumps(roles_payload), now),
    )
    await conn.commit()
    return {
        "id": packet_id,
        "project_id": project_id,
        "round_num": next_round,
        "status": "open",
        "roles": roles_payload,
        "created_at": now,
    }


async def submit_review_report(
    conn: aiosqlite.Connection,
    *,
    packet_id: str,
    project_id: str,
    reviewer_role: str,
    verdict: str,
    findings: list[dict[str, Any]],
    summary: str = "",
    submitted_by: str = "reviewer",
) -> dict[str, Any]:
    if verdict not in {"accept", "minor_revision", "major_revision", "reject"}:
        raise ValueError(f"Invalid verdict: {verdict!r}")
    cur_p = await conn.execute(
        "SELECT id, status, roles_json FROM review_packets WHERE id = ? AND project_id = ?",
        (packet_id, project_id),
    )
    prow = await cur_p.fetchone()
    await cur_p.close()
    if prow is None:
        raise KeyError(f"Review packet {packet_id!r} not found for project {project_id!r}")
    if str(prow["status"] or "") in {"closed", "archived"}:
        raise ValueError(f"Review packet {packet_id!r} is {prow['status']} and no longer accepts reports.")
    parsed_roles = json.loads(prow["roles_json"] or "[]")
    allowed_roles = {str(r.get("role")) for r in parsed_roles if isinstance(r, dict) and r.get("role")}
    allowed_roles |= ALWAYS_ACCEPTED_REVIEWER_ROLES
    if reviewer_role not in allowed_roles:
        raise ValueError(
            f"Unknown reviewer_role {reviewer_role!r}; expected one of {sorted(allowed_roles)}."
        )
    expected_roles = len(parsed_roles) or len(DEFAULT_REVIEWER_ROLES)

    cur_dup = await conn.execute(
        "SELECT id FROM review_reports WHERE packet_id = ? AND reviewer_role = ?",
        (packet_id, reviewer_role),
    )
    dup_row = await cur_dup.fetchone()
    await cur_dup.close()
    now = _utc_now_iso()
    if dup_row is not None:
        report_id = str(dup_row["id"])
        await conn.execute(
            """
            UPDATE review_reports
            SET verdict = ?, findings_json = ?, summary = ?, submitted_by = ?, created_at = ?
            WHERE id = ?
            """,
            (verdict, json.dumps(findings), summary, submitted_by, now, report_id),
        )
    else:
        report_id = str(uuid.uuid4())
        await conn.execute(
            """
            INSERT INTO review_reports (
                id, packet_id, project_id, reviewer_role, verdict, findings_json,
                summary, submitted_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                report_id,
                packet_id,
                project_id,
                reviewer_role,
                verdict,
                json.dumps(findings),
                summary,
                submitted_by,
                now,
            ),
        )
    cur_cnt = await conn.execute(
        "SELECT COUNT(DISTINCT reviewer_role) AS cnt, GROUP_CONCAT(verdict) AS verdicts FROM review_reports WHERE packet_id = ?",
        (packet_id,),
    )
    cnt_row = await cur_cnt.fetchone()
    await cur_cnt.close()
    verdicts_set = set(str((cnt_row["verdicts"] if cnt_row else "") or "").split(","))
    if verdicts_set & {"reject", "major_revision"}:
        await conn.execute(
            "UPDATE review_packets SET status = 'needs_revision' WHERE id = ?",
            (packet_id,),
        )
    elif cnt_row and int(cnt_row["cnt"]) >= expected_roles:
        await conn.execute(
            "UPDATE review_packets SET status = 'completed' WHERE id = ?",
            (packet_id,),
        )
    elif str(prow["status"] or "") == "needs_revision":
        await conn.execute(
            "UPDATE review_packets SET status = 'open' WHERE id = ?",
            (packet_id,),
        )
    await conn.commit()
    return {
        "id": report_id,
        "packet_id": packet_id,
        "project_id": project_id,
        "reviewer_role": reviewer_role,
        "verdict": verdict,
        "findings": findings,
        "summary": summary,
        "created_at": now,
    }


async def list_review_packets(conn: aiosqlite.Connection, project_id: str) -> list[dict[str, Any]]:
    cur = await conn.execute(
        "SELECT * FROM review_packets WHERE project_id = ? ORDER BY round_num DESC",
        (project_id,),
    )
    packets = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    for p in packets:
        p["roles"] = json.loads(p.pop("roles_json") or "[]")
        cr = await conn.execute(
            "SELECT * FROM review_reports WHERE packet_id = ? ORDER BY created_at ASC",
            (p["id"],),
        )
        reports = []
        for rr in await cr.fetchall():
            rd = dict(rr)
            rd["findings"] = json.loads(rd.pop("findings_json") or "[]")
            reports.append(rd)
        await cr.close()
        p["reports"] = reports
    return packets
