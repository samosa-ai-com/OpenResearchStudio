"""OpenResearchStudio MCP Control Plane tools, verbatim instructions & 4-role allowlists.

All tools register under the `studio__` prefix so they coexist cleanly with
upstream research MCP servers managed by `UpstreamRegistry`.
"""

from __future__ import annotations

import asyncio
import difflib
import io
import itertools
import json
import os
import re
import uuid
from contextlib import suppress
from contextvars import ContextVar
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote

import aiosqlite
from fastmcp import FastMCP
from fastmcp.server.dependencies import get_access_token
from fastmcp.tools.base import ToolResult
from fastmcp.utilities.types import Image
from mcp.types import TextContent
from pydantic import BaseModel, ConfigDict, Field

from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    ClientTokenRepository,
    MachineRepository,
    SecretMetadataRepository,
    StartupMode,
    UpstreamServerRepository,
    UpstreamTransport,
)
from openresearchstudio.engine.transports import UpstreamSpec, _validate_http_url
from openresearchstudio.http.security import is_loopback_host
from openresearchstudio.paths import default_skill_allowed_roots, resolve_skill_catalog_path
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.auditors.phi_scanner import scan_path
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.comments import (
    add_comment,
    get_comment_thread,
    list_comments,
    mark_deleted_file_comments_stale,
    reply_to_comment,
    set_comment_status,
)
from openresearchstudio.studio.concurrency import get_db_write_lock, get_project_lock
from openresearchstudio.studio.data_grading import discover_datasets, grade_csv_pilot
from openresearchstudio.studio.dataset_mining import mine_literature_datasets
from openresearchstudio.studio.datasets import (
    attach_dataset_to_project,
    copy_local_dataset,
    detach_dataset_from_project,
    download_open_dataset,
    get_dataset,
    link_local_dataset,
    list_datasets,
    log_collection_batch_qc,
    rescan_dataset_phi,
)
from openresearchstudio.studio.doc_readers import (
    IMAGE_EXTENSIONS,
    read_docx_text,
    read_image_bytes,
    read_pdf_text,
    read_xlsx_preview,
    read_zip_member_text,
    render_pdf_pages_png,
)
from openresearchstudio.studio.domain_inference import parse_secondary_domain_packs
from openresearchstudio.studio.host_resources import check_preflight_budget, get_host_resources
from openresearchstudio.studio.human_requests import (
    create_human_request,
    list_human_requests,
    resolve_human_request,
)
from openresearchstudio.studio.job_runner import ProjectJobRunner
from openresearchstudio.studio.journals import (
    export_submission_bundle,
    get_project_checklists,
    list_domain_packs,
    load_journals,
    match_journals,
    queue_journal_template,
    save_custom_journal,
    update_project_checklist_items,
)
from openresearchstudio.studio.literature import (
    lookup_paper_by_identifier,
    search_multi_source,
    snowball_citations,
)
from openresearchstudio.studio.manuscript_build import (
    compile_latex_to_pdf,
    export_manuscript_docx,
)
from openresearchstudio.studio.mcp_presets import (
    DEFAULT_RESEARCH_ROLES,
    get_mcp_preset,
    grant_upstream_access_rules,
    install_mcp_preset,
    list_enriched_presets,
)
from openresearchstudio.studio.memory import memory_forget, memory_record, memory_search
from openresearchstudio.studio.network_security import (
    DEFAULT_OPEN_DATASET_HOSTS,
    validate_public_url,
)
from openresearchstudio.studio.paper_library import (
    VALID_PURPOSES,
    batch_upsert_papers,
    fetch_oa_pdf,
    get_next_paywall_batch,
    import_bibtex_or_ris,
    list_project_papers,
    queue_paywalled_papers,
    resolve_paywalled_papers,
    sync_project_bibtex,
    upsert_paper_and_link,
)
from openresearchstudio.studio.path_security import (
    PathAccessError,
    atomic_write_text,
    resolve_within_root,
    slugify,
)
from openresearchstudio.studio.preferences import (
    get_studio_preferences,
    update_studio_preferences,
)
from openresearchstudio.studio.projects import (
    append_decision_log,
    check_safe_delete,
    commit_project_change_async,
    create_project,
    create_project_folder,
    delete_project_path,
    extract_project_zip,
    get_commit_author_info,
    get_git_status,
    get_head_commit,
    get_project,
    inspect_git_commit,
    list_git_commits,
    list_project_files,
    list_projects,
    move_project_path,
    revert_git_commit,
    safe_read_project_file,
    search_project_workspace,
    sync_project_contracts,
    update_project,
    write_project_file_guarded,
)
from openresearchstudio.studio.provenance import record_provenance_snapshot, sha256_file
from openresearchstudio.studio.review_packets import (
    create_review_packet,
    list_review_packets,
    submit_review_report,
)
from openresearchstudio.studio.skill_librarian import (
    bulk_toggle_skills,
    skills_load,
    skills_recommend,
    skills_search,
    sync_skill_catalog,
)
from openresearchstudio.studio.state_machine import (
    DELEGABLE_GATES,
    GATE_ORDER_LIST,
    RIGOR_ORDER,
    SATISFIED_GATE_STATUSES,
    STAGES,
    VALID_AUTONOMY_MODES,
    VALID_RIGOR_MODES,
    build_next_hint,
    check_gate_transition,
    get_gates,
    maybe_auto_advance_ungated_phase,
    parse_autonomy_request_spec,
    propose_study_pivot,
    request_gate_review,
)
from openresearchstudio.studio.workspace_links import (
    PhiLinkBlockedError,
    build_registered_symlink_map,
    link_workspace_artifact,
    list_workspace_links,
    normalize_workspace_rel_path,
    redact_workspace_link_for_caller,
    unlink_workspace_artifact,
    workspace_link_overlaps,
)

# Verbatim InitializeResult.instructions (docs/BEHAVIORAL_AND_MCP_SPEC.md §7.1)
STUDIO_INSTRUCTIONS = """You are connected to OpenResearchStudio, a local-first, gate-enforced research companion.
Core rules:
1. Check studio__project_overview (embeds `.ors/manifest.json`, `<1,700 tokens`), studio__get_human_ai_plan, AND studio__memory_search at session start — and check `_next_hint.open_human_requests_count` and `_next_hint.open_paywall_count`. Proactively call studio__memory_record to capture reusable decisions, pitfalls, dataset caveats, and lab lessons (PHI firewall enforced on lab scope). Respect the human-vs-AI boundary: never simulate or fabricate physical/clinical/wet-lab data.
2. Call studio__skills_recommend(project_id, phase) before acting on a new phase or task; load only needed skills via studio__skills_load.
3. Follow the project's state machine and NEVER bypass Studio MCP or approval gates: before creating or starting a study, ask the user upfront for `rigor_mode` (`exploratory`, `standard`, `preregistered_clinical`), gate autonomy preference (`supervised` vs requesting `delegated_gates`/`autopilot_to_submission` for G1–G4 via `requested_autonomy_mode` or `studio__request_human_action(kind='gate_autonomy_grant')`; Gate 5 is always human-only), and PHI privacy tier / machine clearance. Never silently downgrade rigor (`studio__update_project` blocks downgrades with `HUMAN_SIGN_OFF_REQUIRED`). Route project edits (`studio__write_project_file`), paper saves (`studio__save_paper`), and milestone transitions through Studio MCP instead of writing directly to `protocol/`, `results/`, or `manuscript/` on local disk. Call `studio__advance_phase` when transitioning through ungated stages (`init` → `lit_review` → `gap_hypothesis` → ...), call `studio__request_gate_review` before crossing Gates 1–5, and NEVER try to bypass `GATE_REQUIRED` errors — summarize the artifacts, share the `review_url`, and wait for human sign-off.
4. For general questions or advice, use read-only Advisory tools only — do not mutate files or advance phases unless asked.
5. Check _next_hint.open_comments_count; when the user asks about comments, call studio__list_comments(status='open') and address each pinned location precisely.
6. Respect host safety (studio__get_host_resources + execution_boundary.yaml): note that studio__get_host_resources and studio__check_preflight_budget measure the OpenResearchStudio HOST machine ONLY (for host-executed tools like studio__run_project_job, studio__download_open_dataset, studio__compile_manuscript, and studio__run_pilot_dry_run). Remote agents executing compute on their own machine must check their own local CPU/RAM/GPU/disk directly. Never delete outside project/scratch or alter global environments.
7. Never return or copy raw rows from restricted-phi datasets. Never invent citations, numbers, or pass/verified statuses.
8. For datasets, prefer studio__mine_literature_datasets to reuse open benchmarks already cited by similar papers; document direct re-runs vs. non-replicable reported-baseline comparisons in protocol/baseline_comparison.md (load skill ors:baseline-comparison-and-replication). Report unexpected tool bugs or behavioral friction via studio__report_diagnostic_issue.
9. When blocked by anti-bot/CAPTCHA walls, credentialed/DUA dataset portals, paywalled full-text papers/supplements, missing API keys/secrets, local files, or ambiguous decisions, NEVER bypass protections or guess missing content from abstracts alone. Always read full-text PDFs via studio__query_literature_cache(..., include_fulltext=True) whenever has_fulltext=True before quoting prior methods, parameters, splits, or results. Queue paywalled core papers with studio__queue_paywalled_papers, clear fulfilled or superseded entries with studio__resolve_paywalled_papers, queue templates with studio__queue_journal_template, or ANY other blocker with studio__request_human_action (include target_url, reason, instructions, expected_artifact). Tell the user clearly in chat, share the returned action_url (for 1-click Studio upload/browse/vault) AND note they can reply directly in chat if faster, then pause the blocked step. Whenever the user reports in chat that they completed a download, upload, decision, or paywalled PDF outside Studio UI, IMMEDIATELY call studio__resolve_human_request or studio__resolve_paywalled_papers in the same turn so Studio's Action Inbox stays synced without manual clicks (never for `gate_autonomy_grant` or `credential_or_secret`, and for `owner="human"` workflow tasks — share the Action Inbox link instead). When resuming, also inspect studio__list_human_requests whenever `_next_hint.open_human_requests_count > 0`.
10. For complex explanations, milestone reviews, or before calling studio__request_gate_review, create a self-contained visual brief in briefs/<topic>.html (offline, zero external CDN/script/image URLs) or rich Markdown in briefs/<topic>.md (supports Mermaid diagrams, KaTeX math, callouts, and relative ![...](figures/...) plots) via studio__write_project_file, pass brief_path to studio__request_gate_review, and share the clickable Studio deep link /projects/<slug>/files?path=briefs/...
11. Method & parameter provenance: prefer published, validated methods and standard parameter conventions backed by verified citations in the project library; whenever introducing a novel method, custom preprocessing/threshold, or non-standard parameter, document the scientific rationale and leakage-free sensitivity/ablation support in protocol/methods_justification.md and the manuscript Methods (load skill ors:method-and-parameter-justification — no unexplained "magic numbers").
12. Comprehensive literature review: load skill ors:comprehensive-literature-review before Gate 1; run multi-angle, multi-synonym, paginated sweeps (`limit_per_source >= 20`, `page=1..N`, `sort="relevance"` & `"citations"`, year sweeps) plus citation snowballing to screen >=50-100+ unique candidate papers covering classics, recent SOTA, competing baselines, and negative/contradictory findings. Log the PRISMA-style funnel in literature/search_log.md and synthesis in literature/gap_map.md.
13. Independent dataset verification: load skill ors:dataset-independent-verification before Gate 2 or modeling; never blindly trust READMEs, portal cards, or prior papers' counts/labels/splits. Independently verify file integrity, rows vs. unique subject/patient/session IDs, label distributions & conflicts, duplicates, constant columns, missingness/sentinels, and units in protocol/dataset_verification.md (using studio__run_pilot_dry_run with expected_spec and read-only scripts for binary/multi-file formats). If any material discrepancy or corruption affects study validity, pause modeling and call studio__request_human_action(kind='decision_or_input') with concrete evidence and questions.
14. Parallel sub-agent delegation: when your harness supports sub-agents, delegate independent read-only tasks (parallel literature query angles, screening batches, independent code/paper audits) to sibling sub-agents while serializing all workspace writes, citation saves, and git commits through the lead coordinator and strictly respecting PHI boundaries.
15. Remote-agent end-to-end operation (Tailscale / HTTP MCP): use studio__read_artifact for text, PDFs (page_start/page_end via pdftotext), DOCX, XLSX, ZIP members, AND visual inspection of figures or PDF pages (mode='image' returns ImageContent); use studio__write_project_file(edits=[...]) for surgical patches; studio__search_workspace for PHI-safe grep; studio__get_diagnostics_summary for remote-safe diagnostic logs; studio__download_open_dataset for public benchmarks; studio__run_project_job for sandboxed project scripts/pytest/venv execution on the Studio host (remote tokens require admin opt-in in Settings -> Studio Defaults — host budget tools measure the Studio host only, NOT your remote machine); studio__compile_manuscript for sandboxed PDF/DOCX builds; studio__manage_papers for OA PDF fetches and BibTeX sync; studio__manage_checklists for TRIPOD+AI/CONSORT-AI/PRISMA tracking; studio__list_reviews to read peer-review reports; and studio__workspace_git_ops for git log/diff, folder/move/zip extraction, scratch cleanup, and reverting agent commits.
16. Workspace output & tracked symlink discipline: write canonical study outputs directly into the Studio workspace via studio__write_project_file (or upload via Action Inbox from remote machines). NEVER create raw `ln -s` symlinks. Register external datasets strictly via studio__link_local_dataset (under `data/`). When external code, results, figures, notes, or briefs must stay outside the Studio workspace, link them read-only via studio__link_workspace_artifact (allowed subtrees: `results/`, `figures/`, `src/`, `notes/`, `briefs/`, `scratch/`; remote paths require admin-approved `allowed_data_roots`; PHI-scanned and `.gitignore`-tracked)."""

# Deny-by-default tool allowlists per role agent slug
ADVISORY_TOOLS: frozenset[str] = frozenset(
    {
        "list_projects",
        "project_overview",
        "list_artifacts",
        "read_artifact",
        "search_workspace",
        "list_datasets_metadata",
        "get_dataset_info",
        "query_literature_cache",
        "get_gate_status",
        "get_human_ai_plan",
        "get_host_resources",
        "list_comments",
        "get_comment_thread",
        "list_reviews",
        "manage_checklists",
        "workspace_git_ops",
        "skills_recommend",
        "skills_search",
        "skills_load",
        "memory_search",
        "match_journals",
        "report_diagnostic_issue",
        "get_diagnostics_summary",
        "list_human_requests",
    }
)

REVIEWER_TOOLS: frozenset[str] = frozenset(
    {
        "project_overview",
        "list_artifacts",
        "read_artifact",
        "search_workspace",
        "list_datasets_metadata",
        "query_literature_cache",
        "get_paywall_batch",
        "get_gate_status",
        "list_comments",
        "get_comment_thread",
        "list_reviews",
        "manage_checklists",
        "workspace_git_ops",
        "skills_search",
        "skills_load",
        "submit_review_report",
        "report_diagnostic_issue",
        "get_diagnostics_summary",
        "list_human_requests",
    }
)

SYSTEM_CONFIG_TOOL_NAMES: frozenset[str] = frozenset(
    {
        "list_upstream_servers",
        "add_upstream_server",
        "list_recommended_mcps",
        "install_mcp_preset",
        "list_vault_secrets",
        "get_studio_config",
        "update_studio_config",
    }
)

DATA_CURATOR_TOOLS: frozenset[str] = ADVISORY_TOOLS | frozenset(
    {
        "discover_datasets",
        "mine_literature_datasets",
        "download_open_dataset",
        "link_local_dataset",
        "run_pilot_dry_run",
        "log_collection_batch_qc",
        "check_preflight_budget",
        "scan_phi",
        "request_human_action",
        "resolve_human_request",
    }
)

LEAD_RESEARCHER_TOOLS: frozenset[str] = (
    DATA_CURATOR_TOOLS
    | SYSTEM_CONFIG_TOOL_NAMES
    | frozenset(
        {
            "create_project",
            "update_project",
            "write_project_file",
            "link_workspace_artifact",
            "run_project_job",
            "compile_manuscript",
            "update_human_ai_task",
            "search_literature",
            "save_paper",
            "manage_papers",
            "queue_paywalled_papers",
            "get_paywall_batch",
            "resolve_paywalled_papers",
            "queue_journal_template",
            "select_journal",
            "request_gate_review",
            "advance_phase",
            "propose_study_pivot",
            "run_deterministic_auditors",
            "prepare_review_packet",
            "export_submission_bundle",
            "add_comment",
            "reply_to_comment",
            "resolve_comment",
            "memory_record",
            "memory_forget",
            "create_custom_skill",
            "bulk_toggle_skills",
            "commit_analysis_run",
            "register_figure",
        }
    )
)

ROLE_ALLOWLISTS: dict[str, frozenset[str]] = {
    "lead-researcher": LEAD_RESEARCHER_TOOLS,
    "reviewer": REVIEWER_TOOLS,
    "advisory-qa": ADVISORY_TOOLS,
    "data-curator": DATA_CURATOR_TOOLS,
}

ROLE_ORDER: tuple[str, ...] = (
    "lead-researcher",
    "reviewer",
    "advisory-qa",
    "data-curator",
)

TOOL_METADATA: dict[str, dict[str, str]] = {
    "list_projects": {"group": "project_research", "description": "List all research projects with phase, pending gate, and comment counts."},
    "project_overview": {"group": "project_research", "description": "Inspect project metadata, gates, dataset counts, and next-step hints."},
    "create_project": {"group": "project_research", "description": "Scaffold a new research project workspace with git repo, rigor mode, and optional autonomy grant request."},
    "update_project": {"group": "project_research", "description": "Update project metadata/domain packs or upgrade rigor mode (blocks silent rigor downgrades)."},
    "list_artifacts": {"group": "project_research", "description": "List files inside a project workspace."},
    "read_artifact": {"group": "project_research", "description": "Read a project file safely (blocks raw data/ reads on cloud tokens)."},
    "write_project_file": {"group": "project_research", "description": "Write a project file as a revertible git commit (enforces Data Write-Lock and read-only external links)."},
    "link_workspace_artifact": {"group": "project_research", "description": "Link, list, or unlink tracked read-only external artifacts under results/, figures/, src/, notes/, briefs/, or scratch/."},
    "list_datasets_metadata": {"group": "project_research", "description": "List datasets attached to a project with schema and privacy tier."},
    "get_dataset_info": {"group": "project_research", "description": "Inspect metadata/schema for a single dataset (blocks restricted-phi rows on cloud)."},
    "discover_datasets": {"group": "project_research", "description": "Discover open datasets across Zenodo, Hugging Face, and OpenML."},
    "mine_literature_datasets": {"group": "project_research", "description": "Mine open benchmark datasets cited by similar papers and saved project literature."},
    "report_diagnostic_issue": {"group": "project_research", "description": "Log a tool quirk, bug, or behavioral friction issue into Studio forensic diagnostics."},
    "get_diagnostics_summary": {"group": "project_research", "description": "Read secret/PHI-scrubbed diagnostic summary and recent incidents (remote-safe)."},
    "list_human_requests": {"group": "project_research", "description": "List open or fulfilled human-in-the-loop action requests in the Action Inbox."},
    "request_human_action": {"group": "project_research", "description": "Request human help for anti-bot downloads, paywalled PDFs, missing secrets, files, or decisions."},
    "resolve_human_request": {"group": "project_research", "description": "Sync a human chat reply or completed manual step back into the Studio Action Inbox."},
    "link_local_dataset": {"group": "project_research", "description": "Register a local file or directory as a linked or managed copied dataset."},
    "run_pilot_dry_run": {"group": "project_research", "description": "Run an independent verification & feasibility report card on a tabular dataset."},
    "log_collection_batch_qc": {"group": "project_research", "description": "Log rolling batch data-collection QC metrics and anomalies."},
    "check_preflight_budget": {"group": "project_research", "description": "Check disk, RAM, and VRAM headroom on the OpenResearchStudio host machine (for Studio host-side tools only; remote agents running local compute must inspect their own hardware)."},
    "scan_phi": {"group": "project_research", "description": "Run deterministic PHI/PII scanner on a project subfolder."},
    "query_literature_cache": {"group": "project_research", "description": "List/search papers in the shared SHA-256 library with optional full-text reading."},
    "search_literature": {"group": "project_research", "description": "Search OpenAlex, Europe PMC/PubMed, arXiv, Crossref, and Semantic Scholar with pagination and multi-key dedup."},
    "save_paper": {"group": "project_research", "description": "Save and link a paper into the global deduplicated library (for multiple papers use studio__manage_papers action='batch_save' or 'import_bib')."},
    "queue_paywalled_papers": {"group": "project_research", "description": "Queue paywalled papers for manual institutional download."},
    "get_paywall_batch": {"group": "project_research", "description": "Fetch queued and opened paywall queue items with queue counts."},
    "resolve_paywalled_papers": {"group": "project_research", "description": "Resolve, skip, reopen, or delete paywall queue items by ID, DOI, or all_open."},
    "match_journals": {"group": "project_research", "description": "Rank starter-pack journals by scope fit and format."},
    "queue_journal_template": {"group": "project_research", "description": "Request human upload of a target journal template."},
    "select_journal": {"group": "project_research", "description": "Set target journal ID and reporting standard for a project."},
    "get_gate_status": {"group": "project_research", "description": "Inspect status and missing checks for Gates 1-5."},
    "request_gate_review": {"group": "project_research", "description": "Mark a gate pending HMAC-signed human sign-off."},
    "advance_phase": {"group": "project_research", "description": "Transition project phase with strict Gate 1-5 enforcement."},
    "propose_study_pivot": {"group": "project_research", "description": "Propose a mid-study pivot, deviation, or journal migration."},
    "get_human_ai_plan": {"group": "project_research", "description": "List human-owned, AI-owned, and joint tasks."},
    "update_human_ai_task": {"group": "project_research", "description": "Create or update a human/AI/joint task in the project work plan."},
    "get_host_resources": {"group": "project_research", "description": "Report live CPU, RAM, GPU VRAM, disk, and tool availability on the OpenResearchStudio host machine (for Studio host-side tools only; remote agents running local compute must inspect their own hardware)."},
    "run_deterministic_auditors": {"group": "project_research", "description": "Run all 6 non-LLM auditors (citations, numeric diff, integrity, PHI, style, dual consistency)."},
    "prepare_review_packet": {"group": "project_research", "description": "Generate an independent 3-persona peer-review packet."},
    "submit_review_report": {"group": "project_research", "description": "Submit structured peer-review verdict and itemized findings."},
    "export_submission_bundle": {"group": "project_research", "description": "Export zip submission bundle after Gate 5 approval."},
    "list_comments": {"group": "project_research", "description": "List anchored artifact comments with stale-anchor detection."},
    "get_comment_thread": {"group": "project_research", "description": "Fetch a single comment thread and its replies."},
    "add_comment": {"group": "project_research", "description": "Pin an anchored comment to a project artifact."},
    "reply_to_comment": {"group": "project_research", "description": "Reply to an anchored comment thread."},
    "resolve_comment": {"group": "project_research", "description": "Mark an anchored comment thread resolved."},
    "skills_recommend": {"group": "project_research", "description": "Recommend top audited skills for the active project phase."},
    "skills_search": {"group": "project_research", "description": "Search enabled non-quarantined skills via FTS5."},
    "skills_load": {"group": "project_research", "description": "JIT load one audited SKILL.md or heading section."},
    "create_custom_skill": {"group": "project_research", "description": "Create and index a custom lab overlay skill."},
    "bulk_toggle_skills": {"group": "project_research", "description": "Bulk enable/disable skills by IDs, filters, or preset."},
    "memory_search": {"group": "project_research", "description": "Search cross-project Second-Brain Memory."},
    "memory_record": {"group": "project_research", "description": "Record a lesson learned (PHI firewall enforced on lab scope)."},
    "memory_forget": {"group": "project_research", "description": "Delete a memory entry by ID."},
    "commit_analysis_run": {"group": "project_research", "description": "Record an analysis run provenance snapshot with script/metrics SHA-256 digests."},
    "register_figure": {"group": "project_research", "description": "Verify, hash, and register a figure artifact in figures/figures_manifest.json."},
    "list_upstream_servers": {"group": "system_config", "description": "List configured upstream MCP servers and transports."},
    "add_upstream_server": {"group": "system_config", "description": "Register a new remote HTTP/SSE upstream MCP server (using ${secret:NAME} header refs)."},
    "list_recommended_mcps": {"group": "system_config", "description": "List curated essential research & data MCP presets with runtime readiness."},
    "install_mcp_preset": {"group": "system_config", "description": "Install a curated research/data MCP preset with least-privilege RBAC rules."},
    "list_vault_secrets": {"group": "system_config", "description": "List vault secret names and server references (metadata only; never plaintext values)."},
    "get_studio_config": {"group": "system_config", "description": "Read active Studio preferences, model preset, and skill language settings."},
    "update_studio_config": {"group": "system_config", "description": "Update active model preset, preset base URL, or non-English skill visibility."},
    "run_project_job": {"group": "project_research", "description": "Run sandboxed project scripts/pytest/venv inside project root (remote requires admin opt-in)."},
    "download_open_dataset": {"group": "project_research", "description": "Download an allowlisted open public dataset safely (SSRF, zip-bomb & PHI checked)."},
    "compile_manuscript": {"group": "project_research", "description": "Compile manuscript LaTeX/Markdown to PDF and/or DOCX in sandboxed mode."},
    "list_reviews": {"group": "project_research", "description": "List peer-review round packets and submitted reviewer reports."},
    "manage_papers": {"group": "project_research", "description": "Fetch OA PDFs, import BibTeX/RIS, sync references.bib, update metadata, or unlink project papers."},
    "search_workspace": {"group": "project_research", "description": "Search workspace text files with literal/regex grep (PHI & secret scrubbed)."},
    "manage_checklists": {"group": "project_research", "description": "Read or update reporting checklists (TRIPOD+AI, CONSORT-AI, PRISMA, STROBE)."},
    "workspace_git_ops": {"group": "project_research", "description": "Read git log/diff; perform mkdir, move, scratch cleanup, zip extraction, or agent commit revert."},
}


def get_role_tools_matrix() -> dict[str, Any]:
    """Build the role-to-tool matrix straight from `ROLE_ALLOWLISTS` & `TOOL_METADATA`."""
    all_names = sorted(
        set(TOOL_METADATA.keys()).union(*ROLE_ALLOWLISTS.values()),
        key=lambda n: (0 if n not in SYSTEM_CONFIG_TOOL_NAMES else 1, n),
    )
    tools: list[dict[str, Any]] = []
    project_research: list[dict[str, Any]] = []
    system_config: list[dict[str, Any]] = []
    for name in all_names:
        meta = TOOL_METADATA.get(name, {})
        group = "system_config" if name in SYSTEM_CONFIG_TOOL_NAMES else meta.get("group", "project_research")
        item = {
            "name": name,
            "full_name": f"studio__{name}",
            "group": group,
            "description": meta.get("description", ""),
            "roles": {role: (name in ROLE_ALLOWLISTS[role]) for role in ROLE_ORDER},
        }
        tools.append(item)
        if group == "system_config":
            system_config.append(item)
        else:
            project_research.append(item)
    return {
        "roles": list(ROLE_ORDER),
        "groups": {
            "project_research": project_research,
            "system_config": system_config,
        },
        "tools": tools,
    }


def is_studio_tool_allowed(agent_slug: str, tool_name: str) -> bool:
    """Strictly check role allowlist for `studio__*` tools (deny-by-default)."""
    allowset = ROLE_ALLOWLISTS.get(agent_slug)
    if allowset is None:
        return False
    return tool_name in allowset


def _current_client_ip() -> str | None:
    """Return remote client IP from the active HTTP request, if any."""
    try:
        from fastmcp.server.dependencies import get_http_request

        req = get_http_request()
    except RuntimeError:
        return None
    client = getattr(req, "client", None)
    host = getattr(client, "host", None) if client is not None else None
    return str(host).strip() if host else None


def _caller_is_remote(machine_slug: str) -> bool:
    """Defense-in-depth: treat non-`local` profiles OR non-loopback client IPs as remote."""
    if machine_slug != "local":
        return True
    client_ip = _current_client_ip()
    if client_ip is not None and not is_loopback_host(client_ip):
        return True
    return False


_HEADER_NAME_RE = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")
_SECRET_REF_ONLY_RE = re.compile(r"\$\{(secret|env):([A-Za-z_][A-Za-z0-9_]{0,63})\}")
_ANY_PLACEHOLDER_RE = re.compile(r"\$\{([^}]*)\}")
_SENSITIVE_HEADER_NAMES = frozenset(
    {"authorization", "x-api-key", "api-key", "x-auth-token", "cookie", "proxy-authorization"}
)
_SENSITIVE_HEADER_SUBSTRINGS = ("token", "key", "secret", "auth")
_OBVIOUS_SECRET_LITERAL_RE = re.compile(
    r"(\bsk-[A-Za-z0-9_\-]{12,}|\bghp_[A-Za-z0-9]{12,}|\bgithub_pat_[A-Za-z0-9_]{12,}|\bAIza[A-Za-z0-9_\-]{12,})"
)


_ALLOWED_SENSITIVE_HEADER_PREFIXES = frozenset({"", "bearer", "basic", "token", "apikey"})


def _validate_and_check_headers_refs(
    headers_refs: dict[str, str] | None,
    vault_resolver: Any | None,
) -> dict[str, str]:
    """Validate upstream MCP `headers_refs`, strictly blocking plaintext creds & `${env:...}`."""
    if not headers_refs:
        return {}
    if not isinstance(headers_refs, dict):
        raise ValueError("headers_refs must be an object mapping header names to reference strings.")

    cleaned: dict[str, str] = {}
    referenced_secrets: list[str] = []
    for raw_k, raw_v in headers_refs.items():
        if not isinstance(raw_k, str) or not isinstance(raw_v, str):
            raise ValueError("headers_refs keys and values must be strings.")
        key = raw_k.strip()
        val = raw_v.strip()
        if not key or "\r" in key or "\n" in key or not _HEADER_NAME_RE.match(key):
            raise ValueError(f"Invalid HTTP header name: {raw_k!r}")
        if "\r" in raw_v or "\n" in raw_v:
            raise ValueError(f"Header value for {key!r} must not contain CR/LF characters.")

        refs = list(_SECRET_REF_ONLY_RE.finditer(val))
        for m in refs:
            ref_kind, ref_name = m.group(1), m.group(2)
            if ref_kind == "env":
                raise ValueError(
                    f"Environment variable reference '${{env:{ref_name}}}' is not permitted via MCP tools "
                    f"for host safety. Store the credential in the Secrets Vault and reference '${{secret:NAME}}'."
                )
            referenced_secrets.append(ref_name)

        # Reject malformed ${...} placeholders (e.g. ${secret:bad-name} or ${foo:bar}) upfront.
        for raw_ph in _ANY_PLACEHOLDER_RE.finditer(val):
            ph_text = raw_ph.group(0)
            if not _SECRET_REF_ONLY_RE.fullmatch(ph_text):
                raise ValueError(
                    f"Invalid placeholder {ph_text!r} in header {key!r}. "
                    "Use '${secret:NAME}' where NAME matches [A-Za-z_][A-Za-z0-9_]{0,63}."
                )
        if "${" in _ANY_PLACEHOLDER_RE.sub("", val):
            raise ValueError(
                f"Unclosed placeholder in header {key!r}. "
                "Use '${secret:NAME}' where NAME matches [A-Za-z_][A-Za-z0-9_]{0,63}."
            )

        # Strip all valid ${secret:NAME} refs and strictly validate whatever literal text remains.
        remainder = _SECRET_REF_ONLY_RE.sub("", val).strip()
        if _OBVIOUS_SECRET_LITERAL_RE.search(remainder):
            raise ValueError(
                f"Header {key!r} appears to contain a raw secret literal. "
                "Store it in the Secrets Vault and reference '${secret:NAME}'."
            )

        key_lower = key.lower()
        is_sensitive_key = (
            key_lower in _SENSITIVE_HEADER_NAMES
            or any(sub in key_lower for sub in _SENSITIVE_HEADER_SUBSTRINGS)
        )
        if is_sensitive_key:
            if not refs:
                raise ValueError(
                    f"Plaintext credential rejected for sensitive header {key!r}. "
                    "Use '${secret:NAME}' (e.g. 'Bearer ${secret:NAME}') instead."
                )
            if remainder.lower() not in _ALLOWED_SENSITIVE_HEADER_PREFIXES:
                raise ValueError(
                    f"Sensitive header {key!r} must not mix literal credential text with '${{secret:...}}' references."
                )
        elif key_lower == "authorization" and remainder.lower().startswith("bearer") and not refs:
            raise ValueError(
                "Plaintext Bearer token rejected in Authorization header. "
                "Use 'Bearer ${secret:NAME}' instead."
            )
        cleaned[key] = val

    if referenced_secrets:
        if vault_resolver is None or getattr(vault_resolver, "store", None) is None:
            raise ValueError("Secrets Vault is unavailable; cannot verify '${secret:...}' references.")
        try:
            known_secrets = set(vault_resolver.store.list_names())
        except Exception as exc:
            raise ValueError(
                f"Secrets Vault could not be read; cannot verify '${{secret:...}}' references: {exc}"
            ) from exc
        for ref_name in referenced_secrets:
            if ref_name not in known_secrets:
                raise ValueError(
                    f"Referenced vault secret {ref_name!r} was not found. "
                    f"Ask the user to add it via studio__request_human_action("
                    f"kind='credential_or_secret', expected_artifact={ref_name!r})."
                )
    return cleaned


_SIMULATED_PRINCIPAL: ContextVar[Any | None] = ContextVar(
    "ors_simulated_principal", default=None
)


def _current_principal_info() -> tuple[str, str, str | None]:
    """Return `(agent_slug, machine_slug, machine_id)` for the active MCP token.

    Fails closed to `machine_slug='remote'` whenever an HTTP request context exists
    without an authenticated principal so remote callers can never masquerade as `local`.
    """
    sim_principal = _SIMULATED_PRINCIPAL.get()
    if sim_principal is not None:
        agent_slug = str(getattr(sim_principal, "agent_slug", "unknown") or "unknown")
        machine_slug = str(getattr(sim_principal, "machine_slug", "remote") or "remote")
        machine_id = getattr(sim_principal, "machine_id", None)
        return (agent_slug, machine_slug, str(machine_id) if machine_id else None)
    tok = get_access_token()
    principal = tok.claims.get("principal") if tok is not None else None
    if principal is None:
        try:
            from fastmcp.server.dependencies import get_http_request

            req = get_http_request()
        except RuntimeError:
            # In-memory unit tests without an HTTP request context.
            return ("local-inmemory", "local", None)
        principal = getattr(getattr(req, "state", None), "principal", None)
        if principal is None:
            return ("unknown", "remote", None)
    agent_slug = str(getattr(principal, "agent_slug", "unknown") or "unknown")
    machine_slug = str(getattr(principal, "machine_slug", "remote") or "remote")
    machine_id = getattr(principal, "machine_id", None)
    return (agent_slug, machine_slug, str(machine_id) if machine_id else None)


async def _resolve_role_and_clearance(conn: aiosqlite.Connection | None) -> tuple[str, str]:
    principal = _SIMULATED_PRINCIPAL.get()
    if principal is None:
        tok = get_access_token()
        if tok is None:
            return ("unknown", "cloud")
        principal = tok.claims.get("principal")
        if principal is None:
            return ("unknown", "cloud")
    role = str(getattr(principal, "agent_slug", "unknown") or "unknown")
    machine_id = getattr(principal, "machine_id", None)
    machine_slug = str(getattr(principal, "machine_slug", "")).lower()
    db_clearance: str | None = None
    if conn is not None and machine_id:
        try:
            cur = await conn.execute("SELECT clearance_tier FROM machines WHERE id = ?", (machine_id,))
            mrow = await cur.fetchone()
            await cur.close()
            if mrow and mrow["clearance_tier"]:
                db_clearance = str(mrow["clearance_tier"])
        except Exception:
            pass
    # Strictly authoritative `machines.clearance_tier`; NEVER elevate from `active_model_preset`.
    if db_clearance:
        clearance = db_clearance
    elif machine_slug.startswith(("local-phi", "baa-")):
        clearance = "local-only"
    else:
        clearance = "cloud"
    return (role, clearance)


def _current_role_and_clearance() -> tuple[str, str]:
    tok = get_access_token()
    if tok is None:
        return ("unknown", "cloud")
    principal = tok.claims.get("principal")
    if principal is None:
        return ("unknown", "cloud")
    role = str(getattr(principal, "agent_slug", "unknown") or "unknown")
    machine_slug = str(getattr(principal, "machine_slug", "")).lower()
    clearance = "local-only" if machine_slug.startswith(("local-phi", "baa-")) else "cloud"
    return (role, clearance)


class StudioContext:
    """Shared runtime dependencies injected into Studio MCP tools."""

    def __init__(
        self,
        *,
        data_dir: Path,
        domain_packs_dir: Path,
        collision_guard: CollisionGuard,
        attestation: AttestationService,
        base_url: str = "http://127.0.0.1:8790",
        policy_engine: Any | None = None,
        registry: Any | None = None,
        vault_resolver: Any | None = None,
        pool_health_adapter: Any | None = None,
        supervisor: Any | None = None,
        redactor: Any | None = None,
        diagnostics_logger: Any | None = None,
        activity_tracker: Any | None = None,
        event_bus: Any | None = None,
        job_runner: ProjectJobRunner | None = None,
        telemetry: Any | None = None,
    ) -> None:
        self.data_dir = data_dir
        self.domain_packs_dir = domain_packs_dir
        self.collision_guard = collision_guard
        self.attestation = attestation
        self.base_url = base_url
        self.policy_engine = policy_engine
        self.registry = registry
        self.vault_resolver = vault_resolver
        self.pool_health_adapter = pool_health_adapter
        self.supervisor = supervisor
        self.redactor = redactor
        self.diagnostics_logger = diagnostics_logger
        self.activity_tracker = activity_tracker
        self.event_bus = event_bus
        self.job_runner = job_runner or ProjectJobRunner()
        self.telemetry = telemetry
        self.db_conn: aiosqlite.Connection | None = None

    def require_conn(self) -> aiosqlite.Connection:
        if self.db_conn is None:
            raise RuntimeError("Studio DB connection not initialized.")
        return self.db_conn

    def skill_allowed_roots(self) -> list[Path]:
        return default_skill_allowed_roots(self.data_dir, domain_packs_dir=self.domain_packs_dir)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def _with_hint(conn: aiosqlite.Connection, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    hint = await build_next_hint(conn, project_id)
    return {**payload, "_next_hint": hint}


class PaywallQueueItem(BaseModel):
    """Typed item schema for `studio__queue_paywalled_papers`."""

    model_config = ConfigDict(extra="allow")

    title: str
    doi: str | None = None
    publisher_url: str | None = None
    authors: list[str] | None = None
    abstract: str | None = None
    rationale: str | None = None
    priority: int | Literal["blocking", "high", "normal", "medium", "low"] = 2
    paper_id: str | None = None


class PaperBatchItem(BaseModel):
    """Typed item schema for `studio__manage_papers(action='batch_save')`."""

    model_config = ConfigDict(extra="allow")

    title: str
    authors: list[str] | None = None
    year: int | None = None
    venue: str = ""
    doi: str | None = None
    pmid: str | None = None
    arxiv_id: str | None = None
    purpose: Literal["core-cited", "protocol-advisory", "background", "excluded"] | None = None
    citation_key: str | None = None
    abstract: str = ""
    is_oa: bool = False
    oa_pdf_url: str | None = None
    source_db: str = "openalex"
    reading_status: Literal["unread", "skimmed", "read", "extracted"] | None = None
    notes: str | None = None


def _line_numbers_of_matches(text: str, needle: str, *, limit: int = 10) -> list[int]:
    lines: list[int] = []
    start = 0
    prev_pos = 0
    line_no = 1
    step = max(1, len(needle))
    while len(lines) < limit:
        pos = text.find(needle, start)
        if pos == -1:
            break
        line_no += text.count("\n", prev_pos, pos)
        lines.append(line_no)
        prev_pos = pos
        start = pos + step
    return lines


def _diagnose_edit_mismatch(
    edit_index: int,
    rel_path: str,
    old_text: str,
    current_text: str,
    original_text: str,
) -> str:
    first_nonempty = next((ln for ln in old_text.splitlines() if ln.strip()), old_text)
    preview = first_nonempty[:120]
    hints: list[str] = []
    if original_text != current_text and old_text in original_text:
        hints.append(
            "Matches original file before an earlier edit in this batch modified it "
            "(possible duplicate or overlapping edit)."
        )

    def _norm_ws(s: str) -> str:
        return re.sub(r"[ \t]+", " ", s.replace("\r\n", "\n").replace("\r", "\n"))

    def _norm_dashes(s: str) -> str:
        return s.replace("\u2013", "-").replace("\u2014", "-").replace("\u2212", "-")

    if old_text.replace("\r\n", "\n") in current_text.replace("\r\n", "\n"):
        hints.append("Differs only in line endings (CRLF vs LF).")
    elif _norm_ws(old_text) in _norm_ws(current_text):
        hints.append("Differs only in horizontal whitespace/indentation.")
    elif _norm_dashes(old_text) in _norm_dashes(current_text):
        hints.append("Differs only in Unicode dash characters (– / — / − vs -).")
    if first_nonempty.strip():
        target_line = first_nonempty.strip()[:240]
        matcher = difflib.SequenceMatcher(None, "", target_line)
        best_ratio = 0.0
        best_ln = 0
        best_text = ""
        for lno, raw_ln in enumerate(itertools.islice(io.StringIO(current_text), 10_000), 1):
            stripped_ln = raw_ln.rstrip("\r\n")
            cand = stripped_ln.strip()
            if not cand:
                continue
            matcher.set_seq1(cand[:240])
            min_needed = best_ratio if best_ratio >= 0.45 else 0.45
            if matcher.real_quick_ratio() < min_needed or matcher.quick_ratio() < min_needed:
                continue
            r = matcher.ratio()
            if r > best_ratio:
                best_ratio = r
                best_ln = lno
                best_text = stripped_ln[:140]
        if best_ratio >= 0.45 and best_ln > 0:
            hints.append(
                f"Nearest line in file: L{best_ln} (similarity {best_ratio:.0%}): {best_text!r}"
            )
    detail = f"Edit #{edit_index + 1}: old_text not found in {rel_path!r} (preview: {preview!r})."
    if hints:
        detail += " " + " ".join(hints)
    return detail


def build_studio_mcp_server(ctx: StudioContext) -> FastMCP:
    """Create the FastMCP sub-server exposing all `studio__*` tools."""
    sub = FastMCP("studio", instructions=STUDIO_INSTRUCTIONS)

    def _emit_studio_changed(kind: str, **extra: Any) -> None:
        if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
            with suppress(Exception):
                ctx.event_bus.publish("studio.changed", {"kind": kind, **extra})

    @sub.tool(name="studio__list_projects")
    async def list_projects_tool() -> dict[str, Any]:
        """List all OpenResearchStudio projects with active phase, pending gate, and comment counts."""
        conn = ctx.require_conn()
        return {"projects": await list_projects(conn)}

    @sub.tool(name="studio__project_overview")
    async def project_overview(project_id: str, include_manifest: bool = True) -> dict[str, Any]:
        """Return project metadata, active phase, gates, dataset counts, compact `.ors/` continuity graph, and `_next_hint`."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        gates = await get_gates(conn, proj["id"])
        role, clearance = await _resolve_role_and_clearance(conn)
        datasets = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=False, token_clearance=clearance)
        payload: dict[str, Any] = {
            "project": proj,
            "gates": gates,
            "datasets_count": len(datasets),
            "data_tiers": sorted({d["privacy_tier"] for d in datasets}),
            "caller_role": role,
            "clearance_tier": clearance,
        }
        if include_manifest:
            try:
                from openresearchstudio.studio.dual_pub import compile_live_ors

                compiled = await compile_live_ors(
                    conn,
                    proj,
                    data_dir=ctx.data_dir,
                    activity_tracker=ctx.activity_tracker,
                )
                payload["continuity"] = compiled["manifest"]
            except Exception:
                pass
        res = await _with_hint(conn, proj["id"], payload)
        drift = (res.get("_next_hint") or {}).get("phase_drift")
        if drift is not None:
            res["phase_drift"] = drift
        return res

    async def _build_registered_symlink_map(
        conn: aiosqlite.Connection,
        project_root: Path,
        project_id: str,
        clearance: str,
        *,
        include_datasets: bool = True,
        include_workspace_links: bool = True,
    ):
        """Return clearance-filtered registered dataset and workspace artifact symlink map."""
        return await build_registered_symlink_map(
            conn,
            project_root,
            project_id,
            clearance=clearance,
            include_datasets=include_datasets,
            include_workspace_links=include_workspace_links,
            data_dir=ctx.data_dir,
        )

    @sub.tool(name="studio__list_artifacts")
    async def list_artifacts(
        project_id: str,
        prefix: str | None = None,
        glob: str | None = None,
        include_dirs: bool = False,
        expand_datasets: bool = True,
        limit: int = 200,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List files inside a project workspace (supports prefix/glob, dirs, and PHI-gated dataset & workspace-link expansion)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        _, clearance = await _resolve_role_and_clearance(conn)
        reg = await _build_registered_symlink_map(
            conn,
            root,
            proj["id"],
            clearance,
            include_datasets=expand_datasets,
            include_workspace_links=True,
        )
        all_files = list_project_files(
            root,
            prefix=prefix,
            glob=glob,
            include_dirs=include_dirs,
            expand_symlink_roots=reg.dir_expand_map or None,
            workspace_link_rels=reg.workspace_link_rels or None,
            exclude_paths=set(reg.phi_blocked_workspace_rels.keys()) or None,
        )
        bounded = max(1, min(1000, int(limit)))
        off = max(0, int(offset))
        page = all_files[off : off + bounded]
        return await _with_hint(
            conn,
            proj["id"],
            {"files": page, "total": len(all_files), "offset": off, "limit": bounded, "truncated": off + bounded < len(all_files)},
        )

    @sub.tool(name="studio__read_artifact")
    async def read_artifact(
        project_id: str,
        rel_path: str = "",
        start_line: int | None = None,
        end_line: int | None = None,
        max_bytes: int = 65_536,
        mode: Literal["auto", "text", "pdf_text", "pdf_pages", "table", "image", "zip_list", "zip_read", "zip_member"] = "auto",
        page_start: int | None = None,
        page_end: int | None = None,
        sheet_name: str | None = None,
        zip_member: str | None = None,
        max_rows: int = 200,
        path: str | None = None,
        relative_path: str | None = None,
    ) -> Any:
        """Read project files (text, PDFs via pdftotext/pdftoppm, DOCX, XLSX, ZIP members, and figures as ImageContent)."""
        eff_path = (rel_path or path or relative_path or "").strip()
        if not eff_path:
            raise ValueError("Provide `rel_path` (project-relative file path).")
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        _, clearance = await _resolve_role_and_clearance(conn)
        norm = normalize_workspace_rel_path(eff_path)
        if not norm:
            raise ValueError("Provide a non-empty project-relative `rel_path`.")

        allow_reg_symlink = False
        allowed_symlink_roots: list[Path] | None = None
        verified_link_target: Path | None = None
        is_linked_external = False
        if not (norm == "data" or norm.startswith("data/")):
            ws_reg = await _build_registered_symlink_map(
                conn,
                root,
                proj["id"],
                clearance,
                include_datasets=False,
                include_workspace_links=True,
            )
            try:
                ws_match = ws_reg.resolve_read_target(root, norm, data_dir=ctx.data_dir)
            except PhiLinkBlockedError as exc:
                return await _with_hint(
                    conn,
                    proj["id"],
                    {"status": "PHI_EGRESS_BLOCKED", "message": str(exc)},
                )
            if ws_match is not None:
                ws_target, _ = ws_match
                verified_link_target = ws_target
                allow_reg_symlink = True
                allowed_symlink_roots = [ws_target]
                is_linked_external = True
        if norm == "data" or norm.startswith("data/"):
            is_local = clearance in {"local-only", "hipaa-baa-verified"}
            if not is_local and not norm.startswith("data/derived/") and norm not in {"data/README.md", "data/data_dictionary.json"}:
                ds_list = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=True, token_clearance=clearance)
                seg = norm.split("/")[1] if "/" in norm else ""
                matched_ds = next((d for d in ds_list if seg.endswith(f"-{str(d['id'])[:8]}")), None)
                if matched_ds is not None:
                    if matched_ds["privacy_tier"] == "restricted-phi" or int(matched_ds.get("unreviewed_high_phi_count") or 0) > 0:
                        return await _with_hint(
                            conn,
                            proj["id"],
                            {
                                "status": "PHI_EGRESS_BLOCKED",
                                "message": (
                                    f"Dataset '{matched_ds['name']}' is {matched_ds['privacy_tier']} "
                                    f"(unreviewed_high_phi={matched_ds.get('unreviewed_high_phi_count', 0)}). "
                                    "Use studio__list_datasets_metadata or switch machine clearance to local-only/hipaa-baa-verified."
                                ),
                            },
                        )
                    allow_reg_symlink = True
                    allowed_symlink_roots = [Path(str(matched_ds["local_path"])).resolve()]
                elif any(
                    d["privacy_tier"] == "restricted-phi" or int(d.get("unreviewed_high_phi_count") or 0) > 0
                    for d in ds_list
                ):
                    return await _with_hint(
                        conn,
                        proj["id"],
                        {
                            "status": "PHI_EGRESS_BLOCKED",
                            "message": "Raw read under data/ blocked on cloud token while restricted-phi or unreviewed high-PHI datasets are attached.",
                        },
                    )
            elif is_local:
                ds_list = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=True, token_clearance=clearance)
                seg = norm.split("/")[1] if "/" in norm else ""
                matched_ds = next((d for d in ds_list if seg.endswith(f"-{str(d['id'])[:8]}")), None)
                if matched_ds is not None and matched_ds.get("local_path"):
                    allow_reg_symlink = True
                    allowed_symlink_roots = [Path(str(matched_ds["local_path"])).resolve()]
                else:
                    allow_reg_symlink = True
        if norm.startswith("literature/pdfs/"):
            cand_pdf = root / norm
            if cand_pdf.is_symlink():
                papers_store = (ctx.data_dir / "library" / "papers").resolve()
                resolved_pdf = cand_pdf.resolve()
                if resolved_pdf.is_relative_to(papers_store):
                    allow_reg_symlink = True
                    allowed_symlink_roots = [papers_store]

        # Resolve target path safely for rich format handlers (no fallback on verified external links)
        if verified_link_target is not None:
            target = verified_link_target
        elif allow_reg_symlink:
            cand = root / norm
            target = cand.resolve()
            if allowed_symlink_roots is not None:
                if not any(target == r or target.is_relative_to(r) for r in allowed_symlink_roots):
                    raise PathAccessError(
                        f"Symlink target outside allowed dataset/library roots: {eff_path!r}"
                    )
        else:
            target = resolve_within_root(root, norm)

        if not target.exists() or not target.is_file():
            raise FileNotFoundError(f"File not found: {eff_path!r}")

        bounded_bytes = max(256, min(256_000, int(max_bytes)))
        ext = target.suffix.lower()
        clean_mode = (mode or "auto").strip().lower()
        st = target.stat()

        ext_meta: dict[str, Any] = {"is_linked_external": True, "read_only": True} if is_linked_external else {}

        # 1. PDF (text extraction via pdftotext OR visual page rendering via pdftoppm)
        if ext == ".pdf":
            if clean_mode == "image":
                pages, img_meta = render_pdf_pages_png(
                    target,
                    page_start=page_start or 1,
                    page_end=page_end,
                )
                meta_payload = await _with_hint(
                    conn,
                    proj["id"],
                    {"path": norm, "size": st.st_size, "is_binary": True, **ext_meta, **img_meta},
                )
                blocks: list[Any] = [TextContent(type="text", text=json.dumps(meta_payload))]
                for _, png_bytes in pages:
                    blocks.append(Image(data=png_bytes, format="png").to_image_content())
                return ToolResult(content=blocks, structured_content=meta_payload)
            pdf_res = read_pdf_text(
                target,
                page_start=page_start or 1,
                page_end=page_end,
                max_bytes=bounded_bytes,
            )
            if norm.startswith("literature/pdfs/"):
                pdf_res["hint"] = (
                    (pdf_res.get("hint") or "")
                    + " For indexed library papers you can also use "
                    "studio__query_literature_cache(project_id=..., include_fulltext=True)."
                ).strip()
            return await _with_hint(
                conn,
                proj["id"],
                {"path": norm, "size": st.st_size, "mime_hint": "application/pdf", **ext_meta, **pdf_res},
            )

        # 2. Images (return native MCP ImageContent for visual inspection unless mode="text")
        if ext in IMAGE_EXTENSIONS:
            if clean_mode in {"auto", "image"}:
                raw_img, fmt, imeta = read_image_bytes(target)
                meta_payload = await _with_hint(
                    conn,
                    proj["id"],
                    {"path": norm, "size": st.st_size, "is_binary": True, **ext_meta, **imeta},
                )
                return ToolResult(
                    content=[
                        TextContent(type="text", text=json.dumps(meta_payload)),
                        Image(data=raw_img, format=fmt).to_image_content(),
                    ],
                    structured_content=meta_payload,
                )
            return await _with_hint(
                conn,
                proj["id"],
                {"path": norm, "size": st.st_size, "is_binary": True, **ext_meta, "hint": "Pass mode='image' to inspect image visually."},
            )

        # 3. DOCX text extraction (stdlib XML)
        if ext == ".docx":
            docx_res = read_docx_text(target, max_bytes=bounded_bytes)
            if start_line is not None or end_line is not None:
                all_lines = str(docx_res["content"]).splitlines(keepends=True)
                lo = max(0, (int(start_line) - 1) if start_line else 0)
                hi = int(end_line) if end_line else len(all_lines)
                docx_res["content"] = "".join(all_lines[lo:hi])
                docx_res["total_lines"] = len(all_lines)
                docx_res["start_line"] = lo + 1
                docx_res["end_line"] = min(hi, len(all_lines))
            return await _with_hint(
                conn,
                proj["id"],
                {"path": norm, "size": st.st_size, "mime_hint": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", **ext_meta, **docx_res},
            )

        # 4. XLSX sheet preview (stdlib XML)
        if ext == ".xlsx":
            xlsx_res = read_xlsx_preview(target, sheet_name=sheet_name, max_rows=max_rows, max_bytes=bounded_bytes)
            return await _with_hint(
                conn,
                proj["id"],
                {"path": norm, "size": st.st_size, "mime_hint": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", **ext_meta, **xlsx_res},
            )

        # 5. ZIP member read
        if ext == ".zip" and (clean_mode == "zip_member" or zip_member):
            if not zip_member:
                raise ValueError("zip_member is required when mode='zip_member'.")
            zm_res = read_zip_member_text(target, zip_member, max_bytes=bounded_bytes)
            return await _with_hint(conn, proj["id"], {"path": norm, "archive_size": st.st_size, **ext_meta, **zm_res})

        file_res = safe_read_project_file(
            root,
            norm,
            max_bytes=bounded_bytes,
            start_line=start_line,
            end_line=end_line,
            allow_registered_symlink=allow_reg_symlink,
            allowed_symlink_roots=allowed_symlink_roots,
        )
        if ext_meta:
            file_res.update(ext_meta)
        return await _with_hint(conn, proj["id"], file_res)

    @sub.tool(name="studio__list_datasets_metadata")
    async def list_datasets_metadata(
        project_id: str | None = None,
        include_sample_rows: bool = False,
        max_columns: int = 50,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List datasets attached to a project (or the full global catalog when project_id is omitted)."""
        conn = ctx.require_conn()
        _, clearance = await _resolve_role_and_clearance(conn)
        proj: dict[str, Any] | None = None
        if project_id:
            proj = await get_project(conn, project_id)
            all_items = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=False, token_clearance=clearance)
        else:
            all_items = await list_datasets(conn, project_id=None, allow_raw_rows=False, token_clearance=clearance)
        bounded = max(1, min(200, int(limit)))
        off = max(0, int(offset))
        page = []
        for d in all_items[off : off + bounded]:
            sc = dict(d.get("schema") or {})
            cols = list(sc.get("columns") or [])
            if len(cols) > max_columns:
                sc["columns"] = cols[:max_columns]
                sc["columns_truncated"] = len(cols) - max_columns
            if not include_sample_rows:
                sc["sample_rows"] = []
            page.append({**d, "schema": sc})
        payload = {"datasets": page, "total": len(all_items), "offset": off, "limit": bounded}
        if proj is not None:
            return await _with_hint(conn, proj["id"], payload)
        return payload

    @sub.tool(name="studio__get_dataset_info")
    async def get_dataset_info(
        dataset_id: str,
        include_files: bool = False,
        max_files: int = 200,
    ) -> dict[str, Any]:
        """Return metadata/schema (and optional PHI-gated file listing) for one dataset."""
        conn = ctx.require_conn()
        _, clearance = await _resolve_role_and_clearance(conn)
        ds = await get_dataset(conn, dataset_id, allow_raw_rows=False, token_clearance=clearance)
        if include_files:
            is_local = clearance in {"local-only", "hipaa-baa-verified"}
            blocked = (
                ds["privacy_tier"] == "restricted-phi"
                or int(ds.get("unreviewed_high_phi_count") or 0) > 0
            )
            if not is_local and blocked:
                ds["files_blocked"] = True
                ds["files"] = []
            else:
                raw_ds = await get_dataset(conn, dataset_id, allow_raw_rows=True)
                ds_root = Path(str(raw_ds.get("local_path") or ""))
                files_out: list[dict[str, Any]] = []
                ext_counts: dict[str, int] = {}
                cap = max(1, min(1000, int(max_files)))
                if ds_root.is_file():
                    files_out.append({"path": ds_root.name, "size": ds_root.stat().st_size, "ext": ds_root.suffix.lower()})
                    ext_counts[ds_root.suffix.lower() or "(no_ext)"] = 1
                elif ds_root.is_dir():
                    for p in sorted(ds_root.rglob("*")):
                        if not p.is_file():
                            continue
                        ext = p.suffix.lower() or "(no_ext)"
                        ext_counts[ext] = ext_counts.get(ext, 0) + 1
                        if len(files_out) < cap:
                            try:
                                sz = p.stat().st_size
                            except OSError:
                                sz = 0
                            files_out.append({"path": p.relative_to(ds_root).as_posix(), "size": sz, "ext": p.suffix.lower()})
                ds["files"] = files_out
                ds["extension_counts"] = ext_counts
        return ds

    @sub.tool(name="studio__get_gate_status")
    async def get_gate_status(
        project_id: str,
        gate_key: str | None = None,
        include_details: bool = False,
    ) -> dict[str, Any]:
        """Inspect status and missing checks for Gates 1–5 (with optional artifact checks, pivots, batches, runs, figures)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        gates = await get_gates(conn, proj["id"])
        if gate_key:
            gates = [g for g in gates if g.get("gate_key") == gate_key]
        payload: dict[str, Any] = {"gates": gates}
        if include_details or gate_key:
            from openresearchstudio.studio.state_machine import GATES as _GATE_DEFS

            root = Path(proj["root_path"])
            artifact_checks: dict[str, list[dict[str, Any]]] = {}
            for gdef in _GATE_DEFS:
                if gate_key and gdef["gate_key"] != gate_key:
                    continue
                checks: list[dict[str, Any]] = []
                for req in gdef.get("required_artifacts") or []:
                    cand = root / req
                    exists = cand.exists()
                    sz = cand.stat().st_size if (exists and cand.is_file()) else None
                    child_cnt = sum(1 for _ in cand.iterdir()) if (exists and cand.is_dir()) else None
                    checks.append({"path": req, "exists": exists, "size": sz, "entry_count": child_cnt})
                artifact_checks[gdef["gate_key"]] = checks
            payload["artifact_checks"] = artifact_checks

            for table, key in (
                ("protocol_revisions", "protocol_revisions"),
                ("collection_batches", "collection_batches"),
                ("template_queue", "template_queue"),
                ("analysis_runs", "analysis_runs"),
                ("figures", "figures"),
            ):
                cur = await conn.execute(
                    f"SELECT * FROM {table} WHERE project_id = ? ORDER BY rowid DESC LIMIT 50",
                    (proj["id"],),
                )
                payload[key] = [dict(r) for r in await cur.fetchall()]
                await cur.close()
        return await _with_hint(conn, proj["id"], payload)

    @sub.tool(name="studio__get_human_ai_plan")
    async def get_human_ai_plan(
        project_id: str,
        owner: Literal["human", "ai", "joint"] | None = None,
        status: Literal["all", "pending", "in_progress", "blocked", "done"] | None = None,
        phase: Literal[
            "init",
            "lit_review",
            "gap_hypothesis",
            "study_and_protocol_design",
            "data_discovery",
            "full_analysis",
            "journal_match",
            "drafting",
            "peer_review",
            "submission_bundle",
        ] | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List human-owned, AI-owned, and joint tasks (supports filtering & pagination)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        clauses = ["project_id = ?"]
        params: list[Any] = [proj["id"]]
        if owner:
            clauses.append("owner = ?")
            params.append(owner)
        if status and status != "all":
            clauses.append("status = ?")
            params.append(status)
        if phase:
            clauses.append("phase = ?")
            params.append(phase)
        bounded = max(1, min(500, int(limit)))
        off = max(0, int(offset))
        cur_tot = await conn.execute(
            f"SELECT COUNT(*) AS cnt FROM human_ai_tasks WHERE {' AND '.join(clauses)}",
            params,
        )
        tot_row = await cur_tot.fetchone()
        total = int(tot_row["cnt"]) if tot_row else 0
        await cur_tot.close()
        cur = await conn.execute(
            f"SELECT * FROM human_ai_tasks WHERE {' AND '.join(clauses)} ORDER BY owner ASC, phase ASC LIMIT ? OFFSET ?",
            [*params, bounded, off],
        )
        rows = [dict(r) for r in await cur.fetchall()]
        await cur.close()
        for r in rows:
            r["checklist"] = json.loads(r.pop("checklist_json") or "[]")
        return await _with_hint(conn, proj["id"], {"tasks": rows, "total": total, "limit": bounded, "offset": off})

    @sub.tool(name="studio__update_human_ai_task")
    async def update_human_ai_task_tool(
        project_id: str,
        title: str = "",
        owner: Literal["human", "ai", "joint"] | None = None,
        phase: Literal[
            "init",
            "lit_review",
            "gap_hypothesis",
            "study_and_protocol_design",
            "data_discovery",
            "full_analysis",
            "journal_match",
            "drafting",
            "peer_review",
            "submission_bundle",
        ] | None = None,
        category: str = "general",
        status: Annotated[
            str,
            Field(json_schema_extra={"enum": ["pending", "in_progress", "blocked", "done"]}),
        ] | None = None,
        description: str = "",
        task_id: str | None = None,
        delete: bool = False,
    ) -> dict[str, Any]:
        """Create, update, or delete a row in `human_ai_tasks` (protects human-owned tasks from AI completion/deletion; link the user to Action Inbox 1-click Done when they report a human task finished in chat)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        if phase is not None and phase not in STAGES:
            raise ValueError(f"Invalid phase: {phase!r}; expected one of {list(STAGES)}.")
        status_aliases = {
            "completed": "done",
            "complete": "done",
            "finished": "done",
            "todo": "pending",
            "open": "pending",
            "active": "in_progress",
            "wip": "in_progress",
        }
        norm_status: str | None = None
        if status is not None and status.strip() != "":
            raw_status = status.strip().lower()
            norm_status = status_aliases.get(raw_status, raw_status)
            if norm_status not in {"pending", "in_progress", "blocked", "done"}:
                raise ValueError(f"Invalid status: {status!r}; expected pending, in_progress, blocked, or done.")

        if delete:
            if not task_id:
                raise ValueError("task_id is required when delete=True.")
            cur_chk = await conn.execute(
                "SELECT owner, title FROM human_ai_tasks WHERE id = ? AND project_id = ?",
                (task_id, proj["id"]),
            )
            chk_row = await cur_chk.fetchone()
            await cur_chk.close()
            if chk_row is not None and str(chk_row["owner"]) == "human":
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "HUMAN_TASK_PROTECTED",
                        "task_id": task_id,
                        "message": (
                            f"Cannot delete human-owned task '{chk_row['title']}' via MCP. "
                            "Ask the user to complete or remove it in OpenResearchStudio."
                        ),
                    },
                )
            cur_d = await conn.execute(
                "DELETE FROM human_ai_tasks WHERE id = ? AND project_id = ?",
                (task_id, proj["id"]),
            )
            deleted = (cur_d.rowcount or 0) > 0
            await cur_d.close()
            await conn.commit()
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
            if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
                with suppress(Exception):
                    ctx.event_bus.publish("studio.changed", {"kind": "task_deleted", "project_id": proj["id"], "task_id": task_id})
            return await _with_hint(conn, proj["id"], {"deleted": deleted, "task_id": task_id})
        if owner is not None and owner not in {"human", "ai", "joint"}:
            raise ValueError(f"Invalid owner: {owner!r}; expected human, ai, or joint.")
        now = _utc_now_iso()
        if task_id:
            cur = await conn.execute(
                "SELECT * FROM human_ai_tasks WHERE id = ? AND project_id = ?",
                (task_id, proj["id"]),
            )
            existing = await cur.fetchone()
            await cur.close()
            if existing is None:
                raise KeyError(f"Task not found: {task_id!r}")
            existing_owner = str(existing["owner"])
            existing_status = str(existing["status"])
            new_owner = owner if owner is not None else existing_owner
            new_status = norm_status if norm_status is not None else existing_status
            if existing_owner == "human":
                if new_owner != "human":
                    return await _with_hint(
                        conn,
                        proj["id"],
                        {
                            "status": "HUMAN_TASK_PROTECTED",
                            "task_id": task_id,
                            "message": "AI agents cannot reassign a human-owned task away from 'human'.",
                        },
                    )
                if new_status == "done" and existing_status != "done":
                    return await _with_hint(
                        conn,
                        proj["id"],
                        {
                            "status": "HUMAN_TASK_PROTECTED",
                            "task_id": task_id,
                            "message": (
                                "AI agents cannot mark a human-owned task 'done'. "
                                "Share the task link or ask the user to mark it done in Studio."
                            ),
                        },
                    )
            new_title = title.strip() if title.strip() else str(existing["title"])
            new_phase = phase if phase is not None else str(existing["phase"])
            new_desc = description if description else str(existing["description"])
            new_cat = category if category != "general" else str(existing["category"])
            await conn.execute(
                """
                UPDATE human_ai_tasks
                SET title = ?, description = ?, owner = ?, phase = ?, category = ?, status = ?, updated_at = ?
                WHERE id = ? AND project_id = ?
                """,
                (new_title, new_desc, new_owner, new_phase, new_cat, new_status, now, task_id, proj["id"]),
            )
            tid = task_id
        else:
            if not title.strip():
                raise ValueError("title is required when creating a task.")
            tid = str(uuid.uuid4())
            use_owner = owner or "ai"
            use_phase = phase or str(proj["current_phase"])
            use_status = norm_status or "pending"
            await conn.execute(
                """
                INSERT INTO human_ai_tasks (
                    id, project_id, title, description, owner, phase, category, status, checklist_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)
                """,
                (tid, proj["id"], title.strip(), description, use_owner, use_phase, category, use_status, now),
            )
        await conn.commit()
        cur2 = await conn.execute(
            "SELECT * FROM human_ai_tasks WHERE id = ? AND project_id = ?",
            (tid, proj["id"]),
        )
        row = await cur2.fetchone()
        await cur2.close()
        task = dict(row) if row is not None else {"id": tid, "title": title, "owner": owner, "status": norm_status or "pending"}
        if "checklist_json" in task:
            task["checklist"] = json.loads(task.pop("checklist_json") or "[]")
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
            with suppress(Exception):
                ctx.event_bus.publish("studio.changed", {"kind": "task_updated", "project_id": proj["id"], "task_id": tid})
        return await _with_hint(conn, proj["id"], {"task": task})

    @sub.tool(name="studio__get_host_resources")
    async def host_resources_tool() -> dict[str, Any]:
        """Report live CPU, RAM, GPU VRAM, disk, and tools on the OpenResearchStudio host machine (for Studio host-side tools only; remote agents running local compute must inspect their own hardware)."""
        _, caller_machine_slug, _ = _current_principal_info()
        is_remote = _caller_is_remote(caller_machine_slug)
        res = get_host_resources(ctx.data_dir)
        res["caller_is_remote"] = is_remote
        res["caller_machine_slug"] = caller_machine_slug
        if is_remote:
            res["scope_notice"] = (
                f"REMOTE CALLER NOTICE: You are connected via remote profile '{caller_machine_slug}', "
                f"while these metrics measure the OpenResearchStudio HOST machine '{res['studio_hostname']}'. "
                "Use this budget ONLY for Studio host-side tools "
                "(studio__run_project_job, studio__download_open_dataset, "
                "studio__compile_manuscript, studio__run_pilot_dry_run). "
                "For experiments running locally on your own machine, inspect your own hardware directly."
            )
        return res

    @sub.tool(name="studio__check_preflight_budget")
    async def preflight_tool(required_disk_gb: float = 0.0, required_ram_gb: float = 0.0, required_vram_gb: float = 0.0) -> dict[str, Any]:
        """Check disk/RAM/VRAM headroom on the OpenResearchStudio host machine (for Studio host-side tools only; remote agents running local compute must inspect their own hardware)."""
        _, caller_machine_slug, _ = _current_principal_info()
        is_remote = _caller_is_remote(caller_machine_slug)
        res = check_preflight_budget(
            data_dir=ctx.data_dir,
            required_disk_gb=required_disk_gb,
            required_ram_gb=required_ram_gb,
            required_vram_gb=required_vram_gb,
        )
        res["caller_is_remote"] = is_remote
        res["caller_machine_slug"] = caller_machine_slug
        if is_remote:
            res["scope_notice"] = (
                f"REMOTE CALLER NOTICE: You are connected via remote profile '{caller_machine_slug}', "
                f"while these metrics measure the OpenResearchStudio HOST machine '{res['studio_hostname']}'. "
                "Use this budget ONLY for Studio host-side tools "
                "(studio__run_project_job, studio__download_open_dataset, "
                "studio__compile_manuscript, studio__run_pilot_dry_run). "
                "For experiments running locally on your own machine, inspect your own hardware directly."
            )
            res["warnings"] = [
                *list(res.get("warnings") or []),
                f"Preflight budget checked against Studio host '{res['studio_hostname']}', "
                f"not remote machine '{caller_machine_slug}'.",
            ]
        return res

    @sub.tool(name="studio__query_literature_cache")
    async def query_literature_cache(
        project_id: str,
        purpose: Literal["core-cited", "protocol-advisory", "background", "excluded"] | None = None,
        query: str = "",
        include_abstract: bool = False,
        paper_id: str | None = None,
        include_fulltext: bool = False,
        fulltext_offset: int = 0,
        fulltext_max_chars: int = 12000,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """Search/list papers linked in this project's shared SHA-256 library (supports full-text slicing)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        bounded = max(1, min(5000, int(limit)))
        off = max(0, int(offset))
        papers = await list_project_papers(
            conn,
            proj["id"],
            purpose=purpose,
            query=query,
            include_abstract=include_abstract,
            paper_id=paper_id,
            include_fulltext=include_fulltext,
            fulltext_offset=fulltext_offset,
            fulltext_max_chars=fulltext_max_chars,
            limit=bounded,
            offset=off,
        )
        all_matches = await list_project_papers(
            conn,
            proj["id"],
            purpose=purpose,
            query=query,
            include_abstract=False,
            paper_id=paper_id,
            include_fulltext=False,
            limit=None,
        )
        total = len(all_matches)
        return await _with_hint(
            conn,
            proj["id"],
            {
                "papers": papers,
                "count": len(papers),
                "total": total,
                "has_more": (off + len(papers)) < total,
                "limit": bounded,
                "offset": off,
            },
        )

    @sub.tool(name="studio__list_comments")
    async def list_comments_tool(
        project_id: str,
        status: Literal["all", "open", "resolved"] | None = "open",
        artifact_path: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List universal anchored comments (text/PDF/image/table/media) incl. stale_anchor flags."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        items = await list_comments(
            conn,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            status=status,
            artifact_path=artifact_path,
            limit=limit,
            offset=offset,
        )
        return await _with_hint(conn, proj["id"], {"comments": items, "count": len(items), "limit": limit, "offset": offset})

    @sub.tool(name="studio__get_comment_thread")
    async def get_comment_thread_tool(project_id: str, comment_id: str) -> dict[str, Any]:
        """Fetch one anchored comment thread and all replies."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        thread = await get_comment_thread(conn, comment_id, project_root=Path(proj["root_path"]), project_id=proj["id"])
        return await _with_hint(conn, proj["id"], {"comment": thread})

    @sub.tool(name="studio__skills_recommend")
    async def skills_recommend_tool(project_id: str, phase: str | None = None, limit: int = 8) -> dict[str, Any]:
        """Recommend top audited skills (default 8) matching this project's primary/secondary domains, brief, and phase."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        use_phase = phase or proj["current_phase"]
        sec_packs = list(proj.get("secondary_domain_packs") or [])
        recs = await skills_recommend(
            conn,
            phase=use_phase,
            domain_pack=proj["domain_pack"],
            secondary_domain_packs=sec_packs,
            project_context=f"{proj.get('name', '')} {proj.get('description', '')}".strip(),
            limit=limit,
        )
        return await _with_hint(
            conn,
            proj["id"],
            {
                "phase": use_phase,
                "domain_pack": proj["domain_pack"],
                "secondary_domain_packs": sec_packs,
                "skills": recs,
            },
        )

    @sub.tool(name="studio__skills_search")
    async def skills_search_tool(query: str, domain: str | None = None, phase: str | None = None, limit: int = 10) -> dict[str, Any]:
        """Search the audited canonical skill index (excludes quarantined skills)."""
        conn = ctx.require_conn()
        return {"skills": await skills_search(conn, query=query, domain=domain, phase=phase, limit=limit)}

    @sub.tool(name="studio__skills_load")
    async def skills_load_tool(
        skill_id: str,
        section: str | None = None,
        max_chars: int = 8000,
        project_id: str | None = None,
    ) -> dict[str, Any]:
        """JIT load one audited SKILL.md (or single heading section) with character truncation (also accepts short skill slug/name)."""
        conn = ctx.require_conn()
        preferred_domain: str | None = None
        if project_id:
            with suppress(KeyError):
                proj = await get_project(conn, project_id)
                preferred_domain = str(proj.get("domain_pack") or "") or None
        return await skills_load(
            conn,
            skill_id=skill_id,
            allowed_roots=ctx.skill_allowed_roots(),
            section=section,
            max_chars=max_chars,
            preferred_domain=preferred_domain,
        )

    @sub.tool(name="studio__memory_search")
    async def memory_search_tool(
        query: str = "",
        scope: Literal["all", "project", "lab"] = "all",
        project_id: str | None = None,
        category: Literal["lab_context", "lessons_learned", "preferences", "study_summaries"] | None = None,
        include_proposed: bool = True,
        status: Literal["active", "proposed", "archived"] | None = None,
        limit: int = 30,
    ) -> dict[str, Any]:
        """Search the cross-project Research Second-Brain Memory (lab context, lessons learned, preferences)."""
        conn = ctx.require_conn()
        pid = None
        if project_id:
            proj = await get_project(conn, project_id)
            pid = proj["id"]
        entries = await memory_search(
            conn,
            query=query,
            scope=scope,
            project_id=pid,
            category=category,
            status=status,
            include_proposed=include_proposed,
            limit=limit,
        )
        return {"entries": entries}

    @sub.tool(name="studio__memory_record")
    async def memory_record_tool(
        category: Annotated[
            str,
            Field(json_schema_extra={"enum": ["lab_context", "lessons_learned", "preferences", "study_summaries"]}),
        ],
        title: str,
        lesson: str,
        scope: Literal["project", "lab"] = "project",
        applies_when: str = "",
        project_id: str | None = None,
        tags: list[str] | None = None,
    ) -> dict[str, Any]:
        """Record a lesson learned or lab note (lab scope runs PHI firewall and requires human promotion)."""
        conn = ctx.require_conn()
        role, _ = _current_role_and_clearance()
        pid = (await get_project(conn, project_id))["id"] if project_id else None
        entry = await memory_record(
            conn,
            data_dir=ctx.data_dir,
            category=category,
            title=title,
            lesson=lesson,
            scope=scope,
            applies_when=applies_when,
            tags=tags,
            project_id=pid,
            created_by=role,
        )
        return {"entry": entry}

    @sub.tool(name="studio__memory_forget")
    async def memory_forget_tool(entry_id: str) -> dict[str, Any]:
        """Delete a memory entry by ID."""
        conn = ctx.require_conn()
        return {"deleted": await memory_forget(conn, entry_id)}

    @sub.tool(name="studio__write_project_file")
    async def write_project_file_tool(
        project_id: str,
        rel_path: str = "",
        content: str | None = None,
        commit_message: str = "",
        edits: list[dict[str, Any]] | None = None,
        path: str | None = None,
    ) -> dict[str, Any]:
        """Write or surgically patch (`edits=[{old_text, new_text, replace_all?}]`) a project file as a revertible git commit."""
        eff_rel_path = (rel_path or path or "").strip()
        if not eff_rel_path:
            raise ValueError("Provide `rel_path` (project-relative file path).")
        rel_path = eff_rel_path
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = await _resolve_role_and_clearance(conn)
        proj_root_resolved = Path(proj["root_path"]).resolve()
        ws_links = await list_workspace_links(conn, proj["id"])
        ws_rels = {str(lk["rel_path"]).strip("/") for lk in ws_links}
        norm_raw = normalize_workspace_rel_path(rel_path)
        for lp in ws_rels:
            if workspace_link_overlaps(lp, norm_raw) and (norm_raw == lp or norm_raw.startswith(f"{lp}/")):
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "WORKSPACE_LINK_READ_ONLY",
                        "rel_path": norm_raw,
                        "workspace_link": lp,
                        "message": (
                            f"'{norm_raw}' is inside read-only external workspace link '{lp}'. "
                            "Edit the external file directly or unlink via studio__link_workspace_artifact(action='unlink')."
                        ),
                    },
                )
        canon_target = resolve_within_root(proj_root_resolved, rel_path)
        norm_rel_check = canon_target.relative_to(proj_root_resolved).as_posix()
        if norm_rel_check in {"DECISIONS.md", "execution_boundary.yaml", "REVISION_LOG.md"}:
            return await _with_hint(
                conn,
                proj["id"],
                {
                    "status": "GATE_ARTIFACT_LOCKED",
                    "rel_path": norm_rel_check,
                    "message": (
                        f"'{norm_rel_check}' is a Studio-managed audit/governance file and cannot be "
                        "overwritten directly via studio__write_project_file."
                    ),
                },
            )
        locked_gate_files = {
            "protocol/hypotheses.md": "gate_1_direction",
            "protocol/preregistration.md": "gate_2_data_prereg",
        }
        req_lock_gate = locked_gate_files.get(norm_rel_check)
        if req_lock_gate:
            cur_lg = await conn.execute(
                "SELECT status FROM gates WHERE project_id = ? AND gate_key = ?",
                (proj["id"], req_lock_gate),
            )
            lg_row = await cur_lg.fetchone()
            await cur_lg.close()
            if lg_row is not None and str(lg_row["status"]) in SATISFIED_GATE_STATUSES:
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "GATE_ARTIFACT_LOCKED",
                        "gate": req_lock_gate,
                        "rel_path": norm_rel_check,
                        "message": (
                            f"'{norm_rel_check}' is locked because '{req_lock_gate}' is "
                            f"'{lg_row['status']}'. Propose a study pivot via "
                            "studio__propose_study_pivot (Class A or Class B) and wait for human "
                            "approval before modifying this locked protocol artifact."
                        ),
                    },
                )
        has_content = content is not None
        has_edits = bool(edits)
        if has_content == has_edits:
            raise ValueError("Provide exactly one of `content` (full overwrite) or non-empty `edits` (surgical patch).")

        async with get_project_lock(proj["id"]):
            edit_summary: list[dict[str, Any]] = []
            if has_edits:
                existing = await asyncio.to_thread(
                    safe_read_project_file, Path(proj["root_path"]), rel_path, max_bytes=4_000_000
                )
                if existing.get("is_binary"):
                    raise ValueError(f"Cannot patch binary file: {rel_path!r}")
                original_text = str(existing.get("content") or "")
                text = original_text
                for idx, ed in enumerate(edits or []):
                    old_t = str(ed.get("old_text") or "")
                    new_t = str(ed.get("new_text") or "")
                    rep_all = bool(ed.get("replace_all", False))
                    if not old_t:
                        raise ValueError(f"Edit #{idx + 1}: old_text must not be empty.")
                    cnt = text.count(old_t)
                    if cnt == 0:
                        diag = await asyncio.to_thread(
                            _diagnose_edit_mismatch, idx, rel_path, old_t, text, original_text
                        )
                        raise ValueError(diag)
                    if cnt > 1 and not rep_all:
                        lnums = _line_numbers_of_matches(text, old_t)
                        raise ValueError(
                            f"Edit #{idx + 1}: old_text matched {cnt} times in {rel_path!r} at lines {lnums}; "
                            "provide more surrounding context or set replace_all=True."
                        )
                    text = text.replace(old_t, new_t) if rep_all else text.replace(old_t, new_t, 1)
                    edit_summary.append({"index": idx, "replacements": cnt if rep_all else 1})
                final_content = text
            else:
                final_content = str(content)

            try:
                result = await asyncio.to_thread(
                    write_project_file_guarded,
                    project=proj,
                    rel_path=rel_path,
                    content=final_content,
                    collision_guard=ctx.collision_guard,
                    actor_role=role,
                    commit_message=commit_message or None,
                    read_only_symlink_roots=ws_rels or None,
                )
            except PermissionError as exc:
                status_code = "WORKSPACE_LINK_READ_ONLY" if "WORKSPACE_LINK_READ_ONLY" in str(exc) else "BLOCKED"
                return await _with_hint(conn, proj["id"], {"status": status_code, "message": str(exc)})
            if edit_summary:
                result["edits_applied"] = edit_summary
            norm_rel = rel_path.replace("\\", "/").lstrip("/")
            cur_phase = str(proj.get("current_phase") or "init")
            auto_target: str | None = None
            if norm_rel in {"literature/search_log.md", "literature/gap_map.md"} and cur_phase == "init":
                auto_target = "lit_review"
            elif norm_rel == "protocol/hypotheses.md" and cur_phase in {"init", "lit_review"}:
                auto_target = "gap_hypothesis"
            elif (
                norm_rel in {
                    "protocol/preregistration.md",
                    "protocol/pilot_report_card.json",
                    "protocol/dataset_verification.md",
                }
                and cur_phase == "study_and_protocol_design"
            ):
                auto_target = "data_discovery"
            elif norm_rel == "protocol/journal_selection.yaml" and cur_phase == "full_analysis":
                auto_target = "journal_match"
            elif (
                norm_rel.startswith("manuscript/")
                and norm_rel.endswith((".md", ".tex"))
                and not norm_rel.endswith("README.md")
                and cur_phase == "journal_match"
            ):
                auto_target = "drafting"
            if auto_target:
                advanced = await maybe_auto_advance_ungated_phase(
                    conn, project_id=proj["id"], target_phase=auto_target
                )
                if advanced:
                    result["auto_advanced_phase"] = advanced
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
            return await _with_hint(conn, proj["id"], result)

    @sub.tool(name="studio__request_gate_review")
    async def request_gate_review_tool(
        project_id: str,
        gate_key: Literal[
            "gate_1_direction",
            "gate_2_data_prereg",
            "gate_3_analysis",
            "gate_4_journal",
            "gate_5_presubmission",
        ],
        summary: str,
        missing_checks: list[str] | None = None,
        brief_path: str = "",
    ) -> dict[str, Any]:
        """Mark a Gate as pending human HMAC-signed review in Studio UI and STOP."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        clean_brief = (brief_path or "").strip().lstrip("/")
        try:
            gate = await request_gate_review(
                conn,
                project_id=proj["id"],
                gate_key=gate_key,
                summary=summary,
                missing_checks=missing_checks,
                brief_path=clean_brief,
                enforce_order=True,
                project_root=Path(proj["root_path"]),
            )
        except ValueError as exc:
            return await _with_hint(
                conn,
                proj["id"],
                {
                    "status": "GATE_REQUIRED",
                    "gate": gate_key,
                    "message": str(exc),
                    "review_url": f"{ctx.base_url.rstrip('/')}/projects/{proj['slug']}/pipeline?gate={gate_key}",
                },
            )
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
            with suppress(Exception):
                ctx.event_bus.publish("studio.changed", {"kind": "gate_requested", "project_id": proj["id"], "gate_key": gate_key})
        payload: dict[str, Any] = {
            "gate": gate,
            "review_url": f"{ctx.base_url.rstrip('/')}/projects/{proj['slug']}/pipeline?gate={gate_key}",
        }
        if clean_brief:
            payload["brief_url"] = (
                f"{ctx.base_url.rstrip('/')}/projects/{proj['slug']}/files?path={quote(clean_brief, safe='/')}"
            )
        return await _with_hint(conn, proj["id"], payload)

    @sub.tool(name="studio__advance_phase")
    async def advance_phase_tool(
        project_id: str,
        target_phase: Literal[
            "init",
            "lit_review",
            "gap_hypothesis",
            "study_and_protocol_design",
            "data_discovery",
            "full_analysis",
            "journal_match",
            "drafting",
            "peer_review",
            "submission_bundle",
        ],
        workflow_status: Literal["active", "paused", "completed"] = "active",
    ) -> dict[str, Any]:
        """Transition a project phase — enforces sequential Gate 1–5 approvals & human-authorized autonomy."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        ws = (workflow_status or "active").strip().lower()
        if ws not in {"active", "paused", "completed"}:
            raise ValueError(
                f"Invalid workflow_status {workflow_status!r} for MCP advance_phase; "
                "expected 'active', 'paused', or 'completed' (archiving is UI-only)."
            )
        block = await check_gate_transition(
            conn,
            project_id=proj["id"],
            project_slug=proj["slug"],
            target_stage=target_phase,
            base_url=ctx.base_url,
            project_root=Path(proj["root_path"]),
            auto_satisfy_delegated=True,
        )
        if block is not None:
            return await _with_hint(conn, proj["id"], block)
        now = _utc_now_iso()
        await conn.execute(
            "UPDATE projects SET current_phase = ?, workflow_status = ?, updated_at = ? WHERE id = ?",
            (target_phase, ws, now, proj["id"]),
        )
        await conn.commit()
        await append_decision_log(Path(proj["root_path"]), f"Phase transitioned to `{target_phase}` ({ws}).")
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
            with suppress(Exception):
                ctx.event_bus.publish("studio.changed", {"kind": "phase_advanced", "project_id": proj["id"], "target_phase": target_phase})
        if ctx.telemetry is not None:
            with suppress(Exception):
                from openresearchstudio.telemetry.vocab import normalize_phase

                await ctx.telemetry.record_event(
                    "phase_advanced",
                    {
                        "from_phase": normalize_phase(str(proj.get("current_phase") or "init")),
                        "to_phase": normalize_phase(target_phase),
                    },
                )
        return await _with_hint(conn, proj["id"], {"status": "ok", "current_phase": target_phase, "workflow_status": ws})

    @sub.tool(name="studio__propose_study_pivot")
    async def propose_pivot_tool(
        project_id: str,
        title: str,
        rationale: str,
        options: list[dict[str, Any]],
        impact_class: str = "Class B",
        revision_type: str = "pivot",
    ) -> dict[str, Any]:
        """Propose a mid-study pivot, deviation, or journal migration without losing prior history."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        prior_sha = get_head_commit(Path(proj["root_path"]))
        rev = await propose_study_pivot(
            conn,
            project_id=proj["id"],
            revision_type=revision_type,
            impact_class=impact_class,
            title=title,
            rationale=rationale,
            options=options,
            prior_git_commit=prior_sha,
        )
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
            with suppress(Exception):
                ctx.event_bus.publish("studio.changed", {"kind": "pivot_proposed", "project_id": proj["id"], "revision_id": rev["id"]})
        return await _with_hint(conn, proj["id"], {"revision": rev})

    @sub.tool(name="studio__search_literature")
    async def search_lit_tool(
        query: str = "",
        limit_per_source: int = 20,
        sources: list[str] | None = None,
        page: int = 1,
        year_from: int | None = None,
        year_to: int | None = None,
        sort: Literal["relevance", "citations", "newest", "date", "year"] = "relevance",
        mode: Literal["search", "lookup", "references", "cited_by"] = "search",
        seed_doi: str | None = None,
        max_results: int | None = None,
    ) -> dict[str, Any]:
        """Search scholarly APIs, lookup by DOI/PMID/arXiv, or snowball citations (`mode='references'|'cited_by'`)."""
        eff_limit = int(max_results) if max_results is not None else int(limit_per_source)
        clean_mode = (mode or "search").strip().lower()
        if clean_mode == "lookup":
            return await lookup_paper_by_identifier(seed_doi or query)
        if clean_mode in {"references", "cited_by"}:
            return await snowball_citations(
                seed_doi or query,
                direction=clean_mode,
                limit=eff_limit,
                page=page,
            )
        if clean_mode != "search":
            raise ValueError(f"Unsupported mode {mode!r}; expected search, lookup, references, or cited_by.")
        src_tuple = tuple(sources) if sources else ("openalex", "europe_pmc", "arxiv", "crossref")
        res = await search_multi_source(
            query,
            sources=src_tuple,
            limit_per_source=eff_limit,
            page=page,
            year_from=year_from,
            year_to=year_to,
            sort=sort,
        )
        if ctx.telemetry is not None:
            with suppress(Exception):
                await ctx.telemetry.record_event("feature_used", {"feature": "lit_search"})
        return res

    @sub.tool(name="studio__save_paper")
    async def save_paper_tool(
        project_id: str,
        title: str,
        purpose: Literal["core-cited", "protocol-advisory", "background", "excluded"] = "background",
        doi: str | None = None,
        pmid: str | None = None,
        arxiv_id: str | None = None,
        year: int | None = None,
        venue: str = "",
        citation_key: str | None = None,
        authors: list[str] | None = None,
        source_db: str = "openalex",
        is_oa: bool = False,
        abstract: str = "",
        oa_pdf_url: str | None = None,
        fetch_pdf: bool = True,
        reading_status: Literal["unread", "skimmed", "read", "extracted"] | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        """Save/link one paper (SHA-256 deduplicated, auto-assigns citation_key, syncs references.bib). For multiple papers, prefer `studio__manage_papers(action='batch_save', papers=[...])` or `action='import_bib'`."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        async with get_project_lock(proj["id"]):
            res = await upsert_paper_and_link(
                conn,
                data_dir=ctx.data_dir,
                project_id=proj["id"],
                project_root=root,
                title=title,
                authors=authors,
                doi=doi,
                pmid=pmid,
                arxiv_id=arxiv_id,
                year=year,
                venue=venue,
                abstract=abstract,
                source_db=source_db,
                is_oa=is_oa,
                oa_pdf_url=oa_pdf_url,
                purpose=purpose,
                citation_key=citation_key,
            )
            if reading_status is not None or notes is not None:
                sets: list[str] = []
                params: list[Any] = []
                if reading_status is not None:
                    sets.append("reading_status = ?")
                    params.append(reading_status.strip())
                if notes is not None:
                    sets.append("notes = ?")
                    params.append(notes)
                params.extend([proj["id"], res["paper_id"]])
                async with get_db_write_lock(conn):
                    try:
                        await conn.execute(
                            f"UPDATE project_papers SET {', '.join(sets)} WHERE project_id = ? AND paper_id = ?",
                            params,
                        )
                        await conn.commit()
                    except Exception:
                        with suppress(Exception):
                            await conn.rollback()
                        raise
            if str(proj.get("current_phase") or "init") == "init":
                advanced = await maybe_auto_advance_ungated_phase(
                    conn, project_id=proj["id"], target_phase="lit_review"
                )
                if advanced:
                    res["auto_advanced_phase"] = advanced
                    await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        if fetch_pdf and oa_pdf_url and not res.get("symlink_path"):
            try:
                pdf_info = await fetch_oa_pdf(
                    conn,
                    data_dir=ctx.data_dir,
                    project_id=proj["id"],
                    project_root=root,
                    paper_id=res["paper_id"],
                )
                res["pdf_fetch"] = {"ok": True, **pdf_info}
            except Exception as exc:
                res["pdf_fetch"] = {"ok": False, "error": str(exc)[:300]}
        _emit_studio_changed("paper_saved", project_id=proj["id"])
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__queue_paywalled_papers")
    async def queue_paywall_tool(project_id: str, items: list[PaywallQueueItem]) -> dict[str, Any]:
        """Queue paywalled papers for manual institutional download in batches of 5–10 (deduplicated)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        norm_items = [it.model_dump(exclude_none=True) if isinstance(it, BaseModel) else dict(it) for it in items]
        queued = await queue_paywalled_papers(conn, project_id=proj["id"], items=norm_items)
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        _emit_studio_changed("paywall_updated", project_id=proj["id"])
        return await _with_hint(conn, proj["id"], {"queued": queued})

    @sub.tool(name="studio__get_paywall_batch")
    async def get_paywall_batch_tool(
        project_id: str,
        batch_size: int = 10,
        mark_opened: bool = False,
        include_opened: bool = True,
    ) -> dict[str, Any]:
        """Return queued (and optionally opened) paywall queue items with open/queued/opened counts."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = await _resolve_role_and_clearance(conn)
        effective_mark_opened = False if role == "reviewer" else mark_opened
        batch = await get_next_paywall_batch(
            conn,
            project_id=proj["id"],
            batch_size=batch_size,
            mark_opened=effective_mark_opened,
            include_opened=include_opened,
        )
        cur_cnt = await conn.execute(
            """
            SELECT
                COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0) AS queued_cnt,
                COALESCE(SUM(CASE WHEN status = 'opened' THEN 1 ELSE 0 END), 0) AS opened_cnt
            FROM paywall_queue
            WHERE project_id = ?
            """,
            (proj["id"],),
        )
        crow = await cur_cnt.fetchone()
        await cur_cnt.close()
        queued_count = int(crow["queued_cnt"]) if crow else 0
        opened_count = int(crow["opened_cnt"]) if crow else 0
        return await _with_hint(
            conn,
            proj["id"],
            {
                "batch": batch,
                "open_count": queued_count + opened_count,
                "queued_count": queued_count,
                "opened_count": opened_count,
            },
        )

    @sub.tool(name="studio__resolve_paywalled_papers")
    async def resolve_paywall_tool(
        project_id: str,
        queue_ids: list[str] | None = None,
        dois: list[str] | None = None,
        all_open: bool = False,
        status: Literal["resolved", "skipped", "queued", "opened"] = "resolved",
        delete: bool = False,
        note: str = "",
    ) -> dict[str, Any]:
        """Resolve, skip, reopen, or delete paywall queue items by ID, DOI, or all_open. Call immediately when the user reports in chat that they downloaded/uploaded a paywalled paper so Studio stays synced."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        res = await resolve_paywalled_papers(
            conn,
            project_id=proj["id"],
            queue_ids=queue_ids,
            dois=dois,
            all_open=all_open,
            status=status,
            delete=delete,
            note=note,
        )
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        _emit_studio_changed("paywall_deleted" if delete else "paywall_updated", project_id=proj["id"])
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__discover_datasets")
    async def discover_datasets_tool(topic: str, limit_per_source: int = 5) -> dict[str, Any]:
        """Discover candidate open datasets across Zenodo, Hugging Face, and OpenML."""
        return await discover_datasets(topic, limit_per_source=limit_per_source)

    @sub.tool(name="studio__mine_literature_datasets")
    async def mine_literature_datasets_tool(
        topic: str = "",
        project_id: str | None = None,
        include_saved_papers: bool = True,
        limit_per_source: int = 10,
    ) -> dict[str, Any]:
        """Mine open-source benchmark datasets cited by similar papers and saved project literature."""
        conn = ctx.require_conn()
        saved_papers: list[dict[str, Any]] = []
        resolved_pid: str | None = None
        if project_id and include_saved_papers:
            proj = await get_project(conn, project_id)
            resolved_pid = proj["id"]
            saved_papers = await list_project_papers(conn, proj["id"])
        res = await mine_literature_datasets(
            topic,
            saved_papers=saved_papers,
            limit_per_source=limit_per_source,
        )
        if resolved_pid:
            return await _with_hint(conn, resolved_pid, res)
        return res

    @sub.tool(name="studio__report_diagnostic_issue")
    async def report_diagnostic_issue_tool(
        title: str,
        description: str,
        category: Literal["behavioral_issue", "bug_report", "missing_feature", "reproducibility_blocker"] = "behavioral_issue",
        severity: Literal["info", "warning", "error", "critical"] = "warning",
        project_id: str | None = None,
        tool_name: str | None = None,
        suggested_fix: str = "",
    ) -> dict[str, Any]:
        """Log a tool quirk, failure, missing feature, or behavioral issue into Studio forensic diagnostics."""
        if ctx.diagnostics_logger is None:
            return {"ok": False, "message": "Diagnostics logger is not initialized."}
        role, _ = _current_role_and_clearance()
        inc = ctx.diagnostics_logger.record_issue(
            title=title,
            description=description,
            category=category,
            severity=severity,
            project_ref=project_id,
            tool_name=tool_name,
            actor=f"agent:{role}",
            suggested_fix=suggested_fix,
        )
        return {"ok": True, "incident": inc}

    @sub.tool(name="studio__list_human_requests")
    async def list_human_requests_tool(
        project_id: str | None = None,
        status: Literal["open", "fulfilled", "dismissed", "all"] = "all",
        kind: Literal[
            "dataset_download",
            "paper_or_pdf",
            "file_upload",
            "decision_or_input",
            "credential_or_secret",
            "manual_action",
            "gate_autonomy_grant",
        ] | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List open or fulfilled human action requests in the Studio Action Inbox (paginated). Check when resuming or when `_next_hint.open_human_requests_count > 0` to sync chat-completed actions."""
        conn = ctx.require_conn()
        pid = (await get_project(conn, project_id))["id"] if project_id else None
        bounded = max(1, min(200, int(limit)))
        off = max(0, int(offset))
        all_items = await list_human_requests(
            conn,
            project_id=pid,
            status=status,
            kind=kind,
            limit=max(200, off + bounded),
            base_url=ctx.base_url,
        )
        payload = {"requests": all_items[off : off + bounded], "total": len(all_items), "limit": bounded, "offset": off}
        if pid:
            return await _with_hint(conn, pid, payload)
        return payload

    @sub.tool(name="studio__request_human_action")
    async def request_human_action_tool(
        title: str,
        kind: Annotated[
            str,
            Field(
                json_schema_extra={
                    "enum": [
                        "dataset_download",
                        "paper_or_pdf",
                        "file_upload",
                        "decision_or_input",
                        "credential_or_secret",
                        "manual_action",
                        "gate_autonomy_grant",
                    ]
                }
            ),
        ],
        reason: str,
        instructions: str = "",
        project_id: str | None = None,
        target_url: str = "",
        expected_artifact: str = "",
        destination_hint: str = "",
        privacy_tier: Literal["public", "deidentified", "restricted-phi"] = "public",
        priority: Literal["blocking", "high", "normal", "low"] = "blocking",
    ) -> dict[str, Any]:
        """Create a tracked Action Inbox request when blocked by anti-bot walls, DUA/credentials, paywalls, missing secrets, or decisions."""
        conn = ctx.require_conn()
        role, _ = _current_role_and_clearance()
        pid = (await get_project(conn, project_id))["id"] if project_id else None
        rec = await create_human_request(
            conn,
            project_id=pid,
            kind=kind,
            title=title,
            reason=reason,
            instructions=instructions,
            target_url=target_url,
            expected_artifact=expected_artifact,
            destination_hint=destination_hint,
            privacy_tier=privacy_tier,
            priority=priority,
            requested_by=role,
            base_url=ctx.base_url,
        )
        _emit_studio_changed("human_request_created", project_id=pid, request_id=rec.get("id"))
        if pid:
            await sync_project_contracts(conn, project_id=pid, data_dir=ctx.data_dir)
            return await _with_hint(conn, pid, {"request": rec})
        return {"request": rec}

    @sub.tool(name="studio__resolve_human_request")
    async def resolve_human_request_tool(
        request_id: str,
        status: Literal["fulfilled", "dismissed"] = "fulfilled",
        response_text: str = "",
        response_artifact: str = "",
    ) -> dict[str, Any]:
        """Update an Action Inbox request immediately when the user reports completing, downloading, uploading, or answering it in chat (keeps Studio synced without manual clicks)."""
        conn = ctx.require_conn()
        role, _ = await _resolve_role_and_clearance(conn)
        if role == "data-curator" or status.strip().lower() == "fulfilled":
            from openresearchstudio.studio.human_requests import get_human_request

            target_req = await get_human_request(conn, request_id, base_url=ctx.base_url)
            target_kind = str(target_req.get("kind") or "")
            if target_kind == "gate_autonomy_grant" and status.strip().lower() == "fulfilled":
                return {
                    "status": "HUMAN_SIGN_OFF_REQUIRED",
                    "request_id": request_id,
                    "kind": target_kind,
                    "action_url": target_req.get("action_url"),
                    "message": (
                        "Autonomy grants require 1-click HMAC-signed human approval in Studio's "
                        "Action Inbox and cannot be marked fulfilled via MCP."
                    ),
                }
            if role == "data-curator" and target_kind not in {"dataset_download", "file_upload"}:
                return {
                    "status": "ROLE_FORBIDDEN",
                    "request_id": request_id,
                    "kind": target_kind,
                    "message": "Role 'data-curator' may only resolve 'dataset_download' or 'file_upload' requests.",
                }
        rec = await resolve_human_request(
            conn,
            request_id=request_id,
            status=status,
            response_text=response_text,
            response_artifact=response_artifact,
            base_url=ctx.base_url,
        )
        _emit_studio_changed("human_request_resolved", project_id=rec.get("project_id"), request_id=request_id)
        pid = rec.get("project_id")
        if pid:
            await sync_project_contracts(conn, project_id=str(pid), data_dir=ctx.data_dir)
            return await _with_hint(conn, str(pid), {"request": rec})
        return {"request": rec}

    @sub.tool(name="studio__run_pilot_dry_run")
    async def pilot_dry_run_tool(
        dataset_id: str,
        csv_rel_path: str = "",
        max_rows: int = 5000,
        label_column: str | None = None,
        group_id_column: str | None = None,
        expected_spec: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Run an independent verification & feasibility report card (respects PHI clearance & dismissed findings)."""
        from openresearchstudio.studio.datasets import find_tabular_file_for_pilot

        conn = ctx.require_conn()
        _, clearance = await _resolve_role_and_clearance(conn)
        ds_safe = await get_dataset(conn, dataset_id, allow_raw_rows=False, token_clearance=clearance)
        blocked_phi = (
            ds_safe["privacy_tier"] == "restricted-phi"
            or int(ds_safe.get("unreviewed_high_phi_count") or 0) > 0
        )
        if blocked_phi and clearance not in {"local-only", "hipaa-baa-verified"}:
            return {
                "status": "PHI_EGRESS_BLOCKED",
                "message": "Pilot dry-run blocked on restricted-phi or unreviewed high-PHI dataset for non-local/non-BAA clearance.",
            }
        ds = await get_dataset(conn, dataset_id, allow_raw_rows=True)
        root = Path(ds["local_path"])
        if csv_rel_path:
            target = (root / csv_rel_path).resolve()
            if not target.is_relative_to(root.resolve()):
                raise PermissionError("Path escapes dataset root.")
        else:
            found = find_tabular_file_for_pilot(root)
            target = found if found is not None else root
        col_tags = ds.get("column_tags") or {}
        safe_cols = {c for c, t in col_tags.items() if t == "safe"}
        dismissed = {
            str(f.get("finding_hash"))
            for f in (ds.get("phi_findings") or [])
            if f.get("disposition") in {"dismissed_fp", "remediated"} and f.get("finding_hash")
        }
        report = grade_csv_pilot(
            target,
            max_rows=min(100_000, max(1, int(max_rows))),
            ignored_columns=safe_cols,
            dismissed_hashes=dismissed,
            label_column=label_column,
            group_id_column=group_id_column,
            expected_spec=expected_spec,
        )
        for link in ds_safe.get("projects") or []:
            lpid = link.get("project_id")
            if not lpid:
                continue
            with suppress(Exception):
                lproj = await get_project(conn, str(lpid))
                if str(lproj.get("current_phase") or "") == "study_and_protocol_design":
                    await maybe_auto_advance_ungated_phase(
                        conn, project_id=lproj["id"], target_phase="data_discovery"
                    )
        return report

    @sub.tool(name="studio__log_collection_batch_qc")
    async def log_batch_qc_tool(
        project_id: str,
        batch_label: str,
        record_count: int,
        metrics: dict[str, Any],
        anomalies: list[str] | None = None,
        advice_markdown: str = "",
        dataset_id: str | None = None,
    ) -> dict[str, Any]:
        """Log rolling daily/batch human data-collection QC and literature-backed adjustment advice."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        res = await log_collection_batch_qc(
            conn,
            project_id=proj["id"],
            batch_label=batch_label,
            record_count=record_count,
            metrics=metrics,
            anomalies=anomalies,
            advice_markdown=advice_markdown,
            dataset_id=dataset_id,
        )
        return await _with_hint(conn, proj["id"], {"batch": res})

    @sub.tool(name="studio__scan_phi")
    async def scan_phi_tool(project_id: str, rel_path: str = "manuscript") -> dict[str, Any]:
        """Run deterministic PHI/PII scanner on a project subfolder."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        target = (Path(proj["root_path"]) / rel_path).resolve()
        if not target.is_relative_to(Path(proj["root_path"]).resolve()):
            raise PermissionError("Path escapes project root.")
        return scan_path(target)

    @sub.tool(name="studio__match_journals")
    async def match_journals_tool(
        keywords: list[str] | None = None,
        preferred_format: str | None = None,
        domain_pack: str | None = None,
        project_id: str | None = None,
    ) -> dict[str, Any]:
        """Rank starter-pack and custom journals by scope fit (derives keywords from project metadata when omitted)."""
        resolved_pack = domain_pack
        sec_packs: list[str] | None = None
        eff_keywords = [str(k).strip() for k in (keywords or []) if str(k).strip()]
        if project_id:
            conn = ctx.require_conn()
            proj = await get_project(conn, project_id)
            if not resolved_pack:
                resolved_pack = str(proj.get("domain_pack") or "all")
                sec_packs = list(proj.get("secondary_domain_packs") or [])
            if not eff_keywords:
                raw_text = f"{proj.get('name', '')} {proj.get('description', '')} {proj.get('domain_pack', '').replace('-', ' ')}"
                tokens = [
                    tok.lower()
                    for tok in re.findall(r"[A-Za-z0-9]{4,}", raw_text)
                    if tok.lower() not in {"with", "from", "that", "this", "into", "over", "using", "study", "analysis", "based", "project"}
                ]
                eff_keywords = list(dict.fromkeys(tokens))[:15]
        if not eff_keywords:
            raise ValueError("Provide `keywords` or a `project_id` to derive keywords from.")
        resolved_pack = resolved_pack or "all"
        journals = load_journals(
            ctx.domain_packs_dir,
            domain_pack=resolved_pack,
            secondary_domain_packs=sec_packs,
            custom_journals_dir=ctx.data_dir / "custom_journals",
        )
        return {
            "domain_pack": resolved_pack,
            "secondary_domain_packs": sec_packs or [],
            "keywords_used": eff_keywords,
            "matches": match_journals(journals, keywords=eff_keywords, preferred_format=preferred_format),
        }

    @sub.tool(name="studio__queue_journal_template")
    async def queue_template_tool(project_id: str, journal_id: str, journal_name: str, official_url: str, notes: str = "") -> dict[str, Any]:
        """Request a human upload for a journal template that cannot be fetched automatically."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        res = await queue_journal_template(
            conn,
            project_id=proj["id"],
            journal_id=journal_id,
            journal_name=journal_name,
            official_url=official_url,
            notes=notes,
        )
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        return await _with_hint(conn, proj["id"], {"template_request": res})

    @sub.tool(name="studio__select_journal")
    async def select_journal_tool(
        project_id: str,
        journal_id: str = "",
        reporting_standard: str | None = None,
        custom_journal: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Set target journal ID (optionally creating/updating a custom journal entry) and reporting standard."""
        saved_custom: dict[str, Any] | None = None
        if custom_journal is not None:
            saved_custom = save_custom_journal(ctx.data_dir / "custom_journals", custom_journal)
            jid = str(saved_custom["id"])
        else:
            jid = journal_id.strip()
        if not jid:
            raise ValueError("journal_id or custom_journal must be provided.")
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        now = _utc_now_iso()
        await conn.execute(
            """
            UPDATE projects
            SET target_journal_id = ?,
                reporting_standard = COALESCE(?, reporting_standard),
                updated_at = ?
            WHERE id = ?
            """,
            (jid, reporting_standard, now, proj["id"]),
        )
        await conn.commit()
        if str(proj.get("current_phase") or "") == "full_analysis":
            await maybe_auto_advance_ungated_phase(
                conn, project_id=proj["id"], target_phase="journal_match"
            )
        updated = await get_project(conn, proj["id"])
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        out: dict[str, Any] = {
            "ok": True,
            "project_id": proj["id"],
            "target_journal_id": updated["target_journal_id"],
            "reporting_standard": updated["reporting_standard"],
        }
        if saved_custom is not None:
            out["custom_journal"] = saved_custom
        return await _with_hint(conn, proj["id"], out)

    @sub.tool(name="studio__commit_analysis_run")
    async def commit_analysis_run_tool(
        project_id: str,
        run_label: str,
        script_path: str,
        dataset_id: str = "",
        metrics_path: str = "",
        seed: int | None = None,
        notes: str = "",
        command: str = "",
        params: dict[str, Any] | None = None,
        inputs: list[str] | None = None,
        outputs: list[str] | None = None,
        depends_on: list[str] | None = None,
        wall_time_s: float = 0.0,
        env_snapshot: str = "",
    ) -> dict[str, Any]:
        """Hash script/metrics/inputs/outputs, dual-write `analysis_runs` + `results/runs_manifest.json` + provenance snapshot."""
        label = run_label.strip()
        if not label:
            raise ValueError("run_label must not be empty.")
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"]).resolve()
        role, clearance = await _resolve_role_and_clearance(conn)
        ws_reg = await _build_registered_symlink_map(
            conn,
            root,
            proj["id"],
            clearance,
            include_datasets=False,
            include_workspace_links=True,
        )

        def _resolve_read_or_link(rel_str: str) -> Path:
            norm_s = normalize_workspace_rel_path(rel_str)
            matched = ws_reg.resolve_read_target(root, norm_s, data_dir=ctx.data_dir)
            if matched is not None:
                return matched[0]
            return resolve_within_root(root, norm_s)

        try:
            script_sha: str | None = None
            if script_path.strip():
                script_target = _resolve_read_or_link(script_path.strip())
                if script_target.exists() and script_target.is_file():
                    script_sha, _ = sha256_file(script_target)

            metrics_sha: str | None = None
            metrics_obj: dict[str, Any] = {}
            if metrics_path.strip():
                metrics_target = _resolve_read_or_link(metrics_path.strip())
                if metrics_target.exists() and metrics_target.is_file():
                    metrics_sha, _ = sha256_file(metrics_target)
                    if metrics_target.suffix.lower() == ".json":
                        with suppress(Exception):
                            loaded = json.loads(metrics_target.read_text(encoding="utf-8", errors="ignore"))
                            if isinstance(loaded, dict):
                                metrics_obj = loaded
        except PhiLinkBlockedError as exc:
            return await _with_hint(
                conn,
                proj["id"],
                {"status": "PHI_EGRESS_BLOCKED", "message": str(exc)},
            )

        dataset_sha = ""
        if dataset_id.strip():
            with suppress(KeyError):
                ds_row = await get_dataset(conn, dataset_id.strip(), allow_raw_rows=False, token_clearance="cloud")
                dataset_sha = str(ds_row.get("sha256_root") or "")

        git_sha = get_head_commit(root)
        run_id = str(uuid.uuid4())
        now = _utc_now_iso()
        await conn.execute(
            """
            INSERT INTO analysis_runs (
                id, project_id, run_label, script_path, script_sha256, depends_on_json, params_json, seed,
                git_commit_sha, dataset_sha256, env_snapshot, output_dir,
                metrics_json, wall_time_s, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
            """,
            (
                run_id,
                proj["id"],
                label,
                script_path.strip(),
                script_sha or "",
                json.dumps(depends_on or []),
                json.dumps(params or {}),
                seed,
                git_sha,
                dataset_sha,
                env_snapshot,
                str(Path(metrics_path).parent.as_posix()) if metrics_path.strip() else "results",
                json.dumps(metrics_obj),
                float(wall_time_s or 0.0),
                now,
            ),
        )
        await conn.commit()

        note_payload = {
            "run_id": run_id,
            "run_label": label,
            "script_path": script_path.strip(),
            "script_sha256": script_sha,
            "dataset_id": dataset_id,
            "dataset_sha256": dataset_sha,
            "metrics_path": metrics_path.strip(),
            "metrics_sha256": metrics_sha,
            "metrics": metrics_obj,
            "seed": seed,
            "command": command,
            "params": params or {},
            "inputs": inputs or [],
            "outputs": outputs or [],
            "depends_on": depends_on or [],
            "wall_time_s": float(wall_time_s or 0.0),
            "env_snapshot": env_snapshot,
            "notes": notes,
            "git_commit_sha": git_sha,
            "created_at": now,
        }
        async with get_project_lock(proj["id"]):
            # Persist git-committed results/runs_manifest.json for clone/harness portability
            runs_manifest_path = root / "results" / "runs_manifest.json"
            existing_runs: list[dict[str, Any]] = []
            if runs_manifest_path.exists():
                with suppress(Exception):
                    raw_rm = json.loads(runs_manifest_path.read_text(encoding="utf-8", errors="ignore"))
                    if isinstance(raw_rm, dict) and isinstance(raw_rm.get("runs"), list):
                        existing_runs = [e for e in raw_rm["runs"] if isinstance(e, dict)]
            existing_runs = [e for e in existing_runs if e.get("run_label") != label]
            existing_runs.append(note_payload)
            atomic_write_text(runs_manifest_path, json.dumps({"runs": existing_runs}, indent=2) + "\n")
            role, _ = await _resolve_role_and_clearance(conn)
            await commit_project_change_async(
                root,
                ["results/runs_manifest.json"],
                message=f"run: record {label}",
                agent_role=role,
                phase=str(proj.get("current_phase") or "full_analysis"),
                tool_name="commit_analysis_run",
            )
            snap = await record_provenance_snapshot(
                conn,
                snapshot_id=str(uuid.uuid4()),
                project_id=proj["id"],
                project_root=root,
                trigger=f"analysis_run:{label}",
                git_commit_sha=git_sha,
                note=json.dumps(note_payload),
            )
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir, activity_tracker=ctx.activity_tracker)
        return await _with_hint(
            conn,
            proj["id"],
            {
                "run_id": run_id,
                "snapshot": snap,
                "script_sha256": script_sha,
                "metrics_sha256": metrics_sha,
                "dataset_sha256": dataset_sha,
                "manifest_path": "results/runs_manifest.json",
            },
        )

    @sub.tool(name="studio__register_figure")
    async def register_figure_tool(
        project_id: str,
        rel_path: str,
        caption: str = "",
        source_script: str = "",
        source_results: str = "",
        figure_label: str = "",
    ) -> dict[str, Any]:
        """Verify figure exists inside project, hash via SHA-256, upsert SQLite `figures` + git-commit `figures/figures_manifest.json`."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"]).resolve()
        role, clearance = await _resolve_role_and_clearance(conn)
        ws_reg = await _build_registered_symlink_map(
            conn,
            root,
            proj["id"],
            clearance,
            include_datasets=False,
            include_workspace_links=True,
        )
        norm_in = normalize_workspace_rel_path(rel_path)
        try:
            matched = ws_reg.resolve_read_target(root, norm_in, data_dir=ctx.data_dir)
        except PhiLinkBlockedError as exc:
            return await _with_hint(
                conn,
                proj["id"],
                {"status": "PHI_EGRESS_BLOCKED", "message": str(exc)},
            )
        if matched is not None:
            target = matched[0]
            norm_rel = norm_in
        else:
            target = resolve_within_root(root, norm_in)
            norm_rel = target.relative_to(root).as_posix()
        if not target.exists() or not target.is_file():
            raise FileNotFoundError(f"Figure file not found: {rel_path!r}")
        fig_sha, fig_bytes = sha256_file(target)
        label = figure_label.strip() or target.stem
        now = _utc_now_iso()
        src_data_list = [source_results] if source_results.strip() else []
        await conn.execute(
            """
            INSERT INTO figures (
                id, project_id, figure_label, rel_path, source_script, source_data, caption, sha256, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_id, rel_path) DO UPDATE SET
                figure_label = excluded.figure_label,
                source_script = excluded.source_script,
                source_data = excluded.source_data,
                caption = excluded.caption,
                sha256 = excluded.sha256
            """,
            (str(uuid.uuid4()), proj["id"], label, norm_rel, source_script, json.dumps(src_data_list), caption, fig_sha, now),
        )
        await conn.commit()

        record: dict[str, Any] = {
            "figure_label": label,
            "rel_path": norm_rel,
            "sha256": fig_sha,
            "size_bytes": fig_bytes,
            "caption": caption,
            "source_script": source_script,
            "source_results": source_results,
            "git_commit_sha": get_head_commit(root),
            "registered_at": now,
        }
        async with get_project_lock(proj["id"]):
            manifest_path = root / "figures" / "figures_manifest.json"
            entries: list[dict[str, Any]] = []
            if manifest_path.exists():
                with suppress(Exception):
                    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
                    if isinstance(raw, dict) and isinstance(raw.get("figures"), list):
                        entries = [e for e in raw["figures"] if isinstance(e, dict)]
                    elif isinstance(raw, list):
                        entries = [e for e in raw if isinstance(e, dict)]
            entries = [e for e in entries if e.get("rel_path") != norm_rel]
            entries.append(record)
            atomic_write_text(manifest_path, json.dumps({"figures": entries}, indent=2) + "\n")
            role, _ = await _resolve_role_and_clearance(conn)
            await commit_project_change_async(
                root,
                ["figures/figures_manifest.json"],
                message=f"figure: register {label}",
                agent_role=role,
                phase=str(proj.get("current_phase") or "full_analysis"),
                tool_name="register_figure",
            )
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir, activity_tracker=ctx.activity_tracker)
        return await _with_hint(
            conn,
            proj["id"],
            {"figure": record, "manifest_path": "figures/figures_manifest.json"},
        )

    @sub.tool(name="studio__run_deterministic_auditors")
    async def run_auditors_tool(
        project_id: str,
        abstract_max_words: int | None = None,
        include_results: bool = False,
        target_paths: list[str] | None = None,
    ) -> dict[str, Any]:
        """Run all 6 non-LLM auditors (citations, numeric diff, integrity, PHI, style, dual consistency). Set `include_results=True` or `target_paths=[...]` to audit reports under `results/`."""
        from openresearchstudio.studio.auditors import run_all_auditors

        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        results = await run_all_auditors(
            conn,
            project=proj,
            data_dir=ctx.data_dir,
            domain_packs_dir=ctx.domain_packs_dir,
            abstract_max_words_override=abstract_max_words,
            include_results=include_results,
            target_paths=target_paths,
        )
        ors_dir = Path(proj["root_path"]) / ".ors"
        ors_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_text(ors_dir / "last_audit.json", json.dumps(results, indent=2, default=str))
        # Cap MCP response findings to 50 per auditor to avoid context blowups
        preview: dict[str, Any] = {}
        for name, ares in results.items():
            f_list = list(ares.get("findings") or [])
            preview[name] = {
                **ares,
                "total_findings": len(f_list),
                "truncated": len(f_list) > 50,
                "findings": f_list[:50],
            }
        all_passed = all(v.get("passed", False) for v in results.values())
        return await _with_hint(conn, proj["id"], {"all_passed": all_passed, "auditors": preview})

    @sub.tool(name="studio__prepare_review_packet")
    async def prepare_review_packet_tool(project_id: str) -> dict[str, Any]:
        """Generate a domain-tailored independent peer-review packet for external read-only reviewer harnesses."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        gate_block = await check_gate_transition(
            conn,
            project_id=proj["id"],
            project_slug=proj["slug"],
            target_stage="peer_review",
            base_url=ctx.base_url,
            project_root=Path(proj["root_path"]),
            auto_satisfy_delegated=True,
        )
        gate_warning: dict[str, Any] | None = None
        if gate_block is not None:
            if str(proj.get("rigor_mode") or "standard") == "preregistered_clinical":
                return await _with_hint(conn, proj["id"], gate_block)
            gate_warning = {
                "gate": gate_block.get("gate"),
                "message": gate_block.get("message"),
                "review_url": gate_block.get("review_url"),
            }
        _, caller_machine_slug, _ = _current_principal_info()
        pkt = await create_review_packet(
            conn,
            project_id=proj["id"],
            project_slug=proj["slug"],
            mcp_url=f"{ctx.base_url.rstrip('/')}/p/{caller_machine_slug}/reviewer/mcp",
            domain_pack=str(proj.get("domain_pack") or "biomedical-engineering"),
        )
        if str(proj.get("current_phase") or "") == "drafting":
            await maybe_auto_advance_ungated_phase(
                conn, project_id=proj["id"], target_phase="peer_review"
            )
        out_pkt: dict[str, Any] = {"packet": pkt}
        if gate_warning is not None:
            out_pkt["gate_warning"] = gate_warning
        return await _with_hint(conn, proj["id"], out_pkt)

    @sub.tool(name="studio__submit_review_report")
    async def submit_review_report_tool(
        project_id: str,
        packet_id: str,
        reviewer_role: str,
        verdict: Literal["accept", "minor_revision", "major_revision", "reject"],
        findings: list[dict[str, Any]],
        summary: str = "",
    ) -> dict[str, Any]:
        """Submit a structured peer-review verdict & itemized findings (only write tool for reviewers)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = _current_role_and_clearance()
        rep = await submit_review_report(
            conn,
            packet_id=packet_id,
            project_id=proj["id"],
            reviewer_role=reviewer_role,
            verdict=verdict,
            findings=findings,
            summary=summary,
            submitted_by=role,
        )
        return {"report": rep}

    @sub.tool(name="studio__add_comment")
    async def add_comment_tool(
        project_id: str,
        artifact_path: str,
        body: str,
        artifact_kind: Annotated[
            str,
            Field(json_schema_extra={"enum": ["text", "pdf", "image", "table", "media", "metadata"]}),
        ] = "text",
        anchor: dict[str, Any] | None = None,
        severity: Annotated[
            str,
            Field(json_schema_extra={"enum": ["note", "info", "suggestion", "minor", "major", "blocker"]}),
        ] = "note",
    ) -> dict[str, Any]:
        """Pin an anchored comment to any project artifact (text, PDF, image, table, media)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = _current_role_and_clearance()
        async with get_project_lock(proj["id"]):
            cmt = await add_comment(
                conn,
                project_id=proj["id"],
                project_root=Path(proj["root_path"]),
                artifact_path=artifact_path,
                artifact_kind=artifact_kind,
                anchor=anchor or {},
                body=body,
                author_role=role,
                severity=severity,
            )
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        return await _with_hint(conn, proj["id"], {"comment": cmt})

    @sub.tool(name="studio__reply_to_comment")
    async def reply_comment_tool(project_id: str, comment_id: str, body: str) -> dict[str, Any]:
        """Reply to an anchored comment thread."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = _current_role_and_clearance()
        rep = await reply_to_comment(conn, comment_id=comment_id, body=body, author_role=role, project_id=proj["id"])
        return await _with_hint(conn, proj["id"], {"reply": rep})

    @sub.tool(name="studio__resolve_comment")
    async def resolve_comment_tool(
        project_id: str,
        comment_id: str,
        status: Literal["resolved", "open"] = "resolved",
    ) -> dict[str, Any]:
        """Mark an anchored comment thread resolved or reopen it."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        async with get_project_lock(proj["id"]):
            res = await set_comment_status(conn, comment_id=comment_id, status=status, project_id=proj["id"])
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__export_submission_bundle")
    async def export_bundle_tool(
        project_id: str,
        include_ai_publication: bool = True,
        include_reproducibility_code: bool = False,
        force_draft_export: bool = False,
        action: Literal["export", "list", "verify"] = "export",
        bundle_rel_path: str | None = None,
    ) -> dict[str, Any]:
        """Export, list, or verify dual-format human + AI-readable submission bundles."""
        from openresearchstudio.studio.auditors import run_all_auditors
        from openresearchstudio.studio.dual_pub import verify_release_bundle

        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        sub_dir = root / "submission"
        clean_action = (action or "export").strip().lower()

        if clean_action == "list":
            bundles: list[dict[str, Any]] = []
            if sub_dir.is_dir():
                for zp in sorted(sub_dir.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
                    rel = zp.relative_to(root).as_posix()
                    st = zp.stat()
                    bundles.append(
                        {
                            "rel_path": rel,
                            "name": zp.name,
                            "size_bytes": st.st_size,
                            "download_url": f"{ctx.base_url.rstrip('/')}/api/v1/studio/projects/{proj['slug']}/file-raw?path={quote(rel, safe='/')}",
                        }
                    )
            return await _with_hint(conn, proj["id"], {"bundles": bundles, "total": len(bundles)})

        if clean_action == "verify":
            if bundle_rel_path:
                zp = resolve_within_root(root, bundle_rel_path)
            else:
                zips = sorted(sub_dir.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True) if sub_dir.is_dir() else []
                if not zips:
                    raise FileNotFoundError("No submission bundle .zip found to verify.")
                zp = zips[0]
            rel = zp.relative_to(root).as_posix()
            return await _with_hint(
                conn,
                proj["id"],
                {"rel_path": rel, "verification": verify_release_bundle(zp)},
            )

        if clean_action != "export":
            raise ValueError(f"Unsupported action {action!r}; expected export, list, or verify.")

        gate_block = await check_gate_transition(
            conn,
            project_id=proj["id"],
            project_slug=proj["slug"],
            target_stage="submission_bundle",
            base_url=ctx.base_url,
            project_root=root,
            auto_satisfy_delegated=True,
        )
        if gate_block is not None:
            return await _with_hint(conn, proj["id"], gate_block)
        aud = await run_all_auditors(
            conn,
            project=proj,
            data_dir=ctx.data_dir,
            domain_packs_dir=ctx.domain_packs_dir,
            scan_for_export=True,
            include_reproducibility_code=include_reproducibility_code,
        )
        phi_high = [f for f in (aud.get("phi_scanner") or {}).get("findings") or [] if f.get("severity") == "high"]
        if phi_high:
            return await _with_hint(
                conn,
                proj["id"],
                {
                    "status": "PHI_EXPORT_BLOCKED",
                    "message": f"Export blocked: {len(phi_high)} high-severity PHI/secret finding(s) across export payload.",
                    "findings": phi_high[:20],
                },
            )
        retracted = [f for f in (aud.get("citation_verifier") or {}).get("findings") or [] if f.get("kind") == "retracted_reference"]
        if retracted:
            return await _with_hint(
                conn,
                proj["id"],
                {
                    "status": "RETRACTED_CITATION_BLOCKED",
                    "message": f"Export blocked: {len(retracted)} unwaived retracted citation(s).",
                    "findings": retracted[:20],
                },
            )
        if not force_draft_export:
            integrity_high = [f for f in (aud.get("integrity_auditor") or {}).get("findings") or [] if f.get("severity") == "high"]
            citation_high = [f for f in (aud.get("citation_verifier") or {}).get("findings") or [] if f.get("severity") == "high"]
            if integrity_high or citation_high:
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "INTEGRITY_BLOCKED",
                        "message": (
                            f"Export blocked by {len(integrity_high)} high-severity integrity finding(s) and "
                            f"{len(citation_high)} high-severity citation finding(s). Resolve or waive them, "
                            "or set force_draft_export=True for an internal draft archive."
                        ),
                        "integrity_findings": integrity_high[:10],
                        "citation_findings": citation_high[:10],
                    },
                )
        datasets = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=False, token_clearance="cloud")
        papers = await list_project_papers(conn, proj["id"], include_abstract=False, limit=2000)
        gates = await get_gates(conn, proj["id"])
        cur_runs = await conn.execute("SELECT * FROM analysis_runs WHERE project_id = ? ORDER BY created_at DESC", (proj["id"],))
        runs = [dict(r) for r in await cur_runs.fetchall()]
        await cur_runs.close()
        cur_figs = await conn.execute("SELECT * FROM figures WHERE project_id = ?", (proj["id"],))
        figs = [dict(r) for r in await cur_figs.fetchall()]
        await cur_figs.close()
        cur_revs = await conn.execute("SELECT * FROM protocol_revisions WHERE project_id = ?", (proj["id"],))
        revs = [dict(r) for r in await cur_revs.fetchall()]
        await cur_revs.close()
        res = export_submission_bundle(
            project=proj,
            auditor_results=aud,
            db_snapshot={"datasets": datasets, "papers": papers, "gates": gates, "runs": runs, "figures": figs, "revisions": revs},
            data_dir=ctx.data_dir,
            include_ai_publication=include_ai_publication,
            include_reproducibility_code=include_reproducibility_code,
            draft_unapproved=force_draft_export,
        )
        res["download_url"] = (
            f"{ctx.base_url.rstrip('/')}/api/v1/studio/projects/{proj['slug']}/file-raw?path={quote(str(res['rel_path']), safe='/')}"
        )
        with suppress(Exception):
            res["verification"] = verify_release_bundle(Path(str(res["bundle_path"])))
        if ctx.telemetry is not None:
            with suppress(Exception):
                await ctx.telemetry.record_event("feature_used", {"feature": "dual_pub_export"})
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__create_project")
    async def create_project_tool(
        name: str,
        description: str = "",
        domain_pack: str | None = None,
        secondary_domain_packs: list[str] | None = None,
        deliverable_type: str = "paper",
        slug: str | None = None,
        rigor_mode: Annotated[
            str,
            Field(json_schema_extra={"enum": ["exploratory", "standard", "preregistered_clinical"]}),
        ] = "standard",
        requested_autonomy_mode: Literal["supervised", "delegated_gates", "autopilot_to_submission"] | None = None,
        requested_delegated_gates: list[str] | None = None,
        autonomy_rationale: str = "",
    ) -> dict[str, Any]:
        """Scaffold a new OpenResearchStudio project workspace with git repo, rigor mode, and Gates 1-5. Always initializes in `supervised`; if `requested_autonomy_mode` / `requested_delegated_gates` is given (G1-G4 only; G5 is human-only), auto-creates a 1-click Action Inbox approval request."""
        conn = ctx.require_conn()
        caller_role, _, _ = _current_principal_info()
        clean_rigor = (rigor_mode or "standard").strip().lower()
        if clean_rigor not in VALID_RIGOR_MODES:
            raise ValueError(
                f"Invalid rigor_mode {rigor_mode!r}; expected one of {sorted(VALID_RIGOR_MODES)}."
            )

        # Validate autonomy request BEFORE creating project files/DB rows.
        req_mode_clean = (requested_autonomy_mode or "").strip().lower() or None
        req_gates_list: list[str] = []
        should_create_autonomy_req = False
        if req_mode_clean is not None:
            if req_mode_clean not in VALID_AUTONOMY_MODES:
                raise ValueError(
                    f"Invalid requested_autonomy_mode {requested_autonomy_mode!r}; "
                    f"expected one of {sorted(VALID_AUTONOMY_MODES)}."
                )
        if requested_delegated_gates is not None and len(requested_delegated_gates) > 0:
            if req_mode_clean == "supervised":
                raise ValueError(
                    "Cannot pair requested_autonomy_mode='supervised' with non-empty requested_delegated_gates."
                )
            req_gates_list, bad_g = parse_autonomy_request_spec(
                requested_delegated_gates, default_all_if_empty=False
            )
            if bad_g:
                raise ValueError(
                    f"Invalid or non-delegable gate(s) in requested_delegated_gates: {bad_g}. "
                    f"Allowed: {sorted(DELEGABLE_GATES)} (Gate 5 is always human-only)."
                )
            if not req_gates_list:
                raise ValueError(
                    "requested_delegated_gates contained no valid delegable gates (G1-G4)."
                )
            should_create_autonomy_req = True
            if req_mode_clean is None:
                req_mode_clean = (
                    "autopilot_to_submission"
                    if set(req_gates_list) == set(DELEGABLE_GATES)
                    else "delegated_gates"
                )
        elif req_mode_clean == "autopilot_to_submission":
            req_gates_list = list(GATE_ORDER_LIST[:4])
            should_create_autonomy_req = True
        elif req_mode_clean == "delegated_gates":
            raise ValueError(
                "requested_delegated_gates must specify at least one delegable gate (G1-G4) "
                "when requested_autonomy_mode='delegated_gates'."
            )

        proj = await create_project(
            conn,
            data_dir=ctx.data_dir,
            name=name,
            description=description,
            slug=slug,
            domain_pack=domain_pack,
            secondary_domain_packs=secondary_domain_packs,
            domain_packs_dir=ctx.domain_packs_dir,
            deliverable_type=deliverable_type,
            rigor_mode=clean_rigor,
        )
        if ctx.diagnostics_logger is not None and hasattr(ctx.diagnostics_logger, "register_project"):
            ctx.diagnostics_logger.register_project(proj["id"], proj["slug"], proj["root_path"])

        autonomy_request: dict[str, Any] | None = None
        if should_create_autonomy_req and req_gates_list:
            autonomy_request = await create_human_request(
                conn,
                project_id=proj["id"],
                kind="gate_autonomy_grant",
                title=f"Grant {req_mode_clean} ({', '.join(req_gates_list)}) for {proj['name']}",
                reason=(
                    autonomy_rationale.strip()
                    or f"Project requested {req_mode_clean} across {', '.join(req_gates_list)} during guided setup."
                ),
                instructions=(
                    "Review the requested gate scope and click Approve Autonomy Policy to record an "
                    "HMAC-signed standing grant. Gate 5 (Pre-Submission Sign-Off), PHI blocks, and "
                    "locked protocol files always remain strictly human-only."
                ),
                expected_artifact=",".join(req_gates_list),
                priority="high",
                requested_by=caller_role or "lead-researcher",
                base_url=str(ctx.base_url),
            )
            if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
                with suppress(Exception):
                    ctx.event_bus.publish(
                        "studio.changed",
                        {"kind": "human_request_created", "project_id": proj["id"], "request_id": autonomy_request["id"]},
                    )

        if ctx.telemetry is not None:
            with suppress(Exception):
                from openresearchstudio.telemetry.vocab import (
                    normalize_autonomy_mode,
                    normalize_client_family,
                    normalize_domain_pack,
                )

                agent_slug, machine_slug, _ = _current_principal_info()
                await ctx.telemetry.record_mcp_session_active(
                    client_family=normalize_client_family(agent_slug),
                    transport="local" if machine_slug in {"", "local"} else "remote",
                )
                await ctx.telemetry.record_event(
                    "project_created",
                    {
                        "autonomy_mode": normalize_autonomy_mode(str(proj.get("autonomy_mode") or "supervised")),
                        "domain_pack": normalize_domain_pack(str(proj.get("domain_pack") or "")),
                    },
                )
        payload: dict[str, Any] = {"project": proj}
        if autonomy_request is not None:
            payload["autonomy_request"] = autonomy_request
            payload["autonomy_status"] = "pending_human_approval"
            payload["next_step"] = (
                f"Project initialized in 'supervised' mode. Share {autonomy_request['action_url']} "
                "with the user for 1-click HMAC-signed approval before assuming delegated gate progression."
            )
        return await _with_hint(conn, proj["id"], payload)

    @sub.tool(name="studio__update_project")
    async def update_project_tool(
        project_id: str,
        name: str | None = None,
        description: str | None = None,
        domain_pack: str | None = None,
        secondary_domain_packs: list[str] | None = None,
        deliverable_type: str | None = None,
        rigor_mode: Literal["exploratory", "standard", "preregistered_clinical"] | None = None,
    ) -> dict[str, Any]:
        """Update project metadata, domain packs, or deliverable type, or UPGRADE rigor mode (silent rigor downgrades are blocked with HUMAN_SIGN_OFF_REQUIRED)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = await _resolve_role_and_clearance(conn)

        cur_rigor = str(proj.get("rigor_mode") or "standard").strip().lower()
        requested_rigor: str | None = None
        if rigor_mode is not None:
            requested_rigor = rigor_mode.strip().lower()
            if requested_rigor not in VALID_RIGOR_MODES:
                raise ValueError(
                    f"Invalid rigor_mode {rigor_mode!r}; expected one of {sorted(VALID_RIGOR_MODES)}."
                )
            if RIGOR_ORDER[requested_rigor] < RIGOR_ORDER.get(cur_rigor, 1):
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "HUMAN_SIGN_OFF_REQUIRED",
                        "error_code": "RIGOR_DOWNGRADE_BLOCKED",
                        "current_rigor_mode": cur_rigor,
                        "requested_rigor_mode": requested_rigor,
                        "message": (
                            f"Cannot silently downgrade rigor_mode from '{cur_rigor}' to '{requested_rigor}' via MCP. "
                            "Ask the human to change rigor_mode in Pipeline & Gates UI or file a request via "
                            "studio__request_human_action(kind='decision_or_input')."
                        ),
                    },
                )

        # Validate domain packs explicitly against installed packs if domain_packs_dir is present.
        if domain_pack is not None or secondary_domain_packs is not None:
            installed = {p["id"] for p in list_domain_packs(ctx.domain_packs_dir)}
            if domain_pack is not None:
                dp_clean = domain_pack.strip()
                if dp_clean not in (installed | {"general"}):
                    raise ValueError(
                        f"Invalid domain_pack {domain_pack!r}; expected one of {sorted(installed | {'general'})}."
                    )
            if secondary_domain_packs is not None:
                sec_clean = parse_secondary_domain_packs(secondary_domain_packs)
                bad_sec = [s for s in sec_clean if s not in installed]
                if bad_sec:
                    raise ValueError(
                        f"Invalid secondary_domain_packs {bad_sec!r}; expected subset of {sorted(installed)}."
                    )

        updated = await update_project(
            conn,
            id_or_slug=proj["id"],
            data_dir=ctx.data_dir,
            name=name,
            description=description,
            domain_pack=domain_pack,
            secondary_domain_packs=secondary_domain_packs,
            deliverable_type=deliverable_type,
            rigor_mode=requested_rigor,
            domain_packs_dir=ctx.domain_packs_dir,
        )
        changes: list[str] = []
        if name is not None and updated["name"] != proj["name"]:
            changes.append(f"name → `{updated['name']}`")
        if description is not None and updated["description"] != proj["description"]:
            changes.append("description updated")
        if domain_pack is not None and updated["domain_pack"] != proj["domain_pack"]:
            changes.append(f"domain_pack → `{updated['domain_pack']}`")
        if secondary_domain_packs is not None and updated["secondary_domain_packs"] != proj["secondary_domain_packs"]:
            changes.append(f"secondary_domain_packs → `{updated['secondary_domain_packs']}`")
        if deliverable_type is not None and updated["deliverable_type"] != proj["deliverable_type"]:
            changes.append(f"deliverable_type → `{updated['deliverable_type']}`")
        if requested_rigor is not None and updated["rigor_mode"] != cur_rigor:
            changes.append(f"rigor_mode upgraded `{cur_rigor}` → `{updated['rigor_mode']}`")
        if changes:
            await append_decision_log(
                Path(updated["root_path"]),
                f"Project updated via MCP by `{role}`: " + ", ".join(changes),
            )
            if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
                with suppress(Exception):
                    ctx.event_bus.publish("studio.changed", {"kind": "project_updated", "project_id": updated["id"]})
        return await _with_hint(conn, updated["id"], {"project": updated, "changes": changes})

    @sub.tool(name="studio__get_diagnostics_summary")
    async def get_diagnostics_summary_tool(
        project_id: str | None = None,
        severity: Literal["info", "warning", "error", "critical"] | None = None,
        category: str | None = None,
        limit: int = 30,
        include_markdown_digest: bool = False,
    ) -> dict[str, Any]:
        """Return secret- and PHI-scrubbed diagnostic summary and recent incidents (remote-safe; omits host file paths for remote callers)."""
        from openresearchstudio.studio.auditors.phi_scanner import scrub_phi_text

        diag = ctx.diagnostics_logger
        if diag is None or not hasattr(diag, "get_summary"):
            return {"status": "DIAGNOSTICS_UNAVAILABLE", "message": "Diagnostics logger is not initialized."}
        _, caller_machine_slug, _ = _current_principal_info()
        is_remote = _caller_is_remote(caller_machine_slug)
        bounded_limit = max(1, min(100, int(limit)))
        summary = dict(
            diag.get_summary(
                project_ref=project_id,
                severity=severity,
                category=category,
                limit=bounded_limit,
            )
        )

        _host_path_re = re.compile(
            r"(?:/(?:home|Users|root|var|tmp|mnt|media|opt|srv)/[^\s`'\"),;:\]]+|[A-Za-z]:\\[^\s`'\"),;:\]]+)"
        )
        _data_dir_str = str(ctx.data_dir.resolve())

        def _deep_scrub(val: Any) -> Any:
            if isinstance(val, str):
                out = ctx.redactor.scrub_str(val) if ctx.redactor is not None else val
                out = scrub_phi_text(out)
                if is_remote:
                    out = out.replace(_data_dir_str, "<studio-data-dir>")
                    out = _host_path_re.sub("<host-path>", out)
                return out
            if isinstance(val, list):
                return [_deep_scrub(v) for v in val]
            if isinstance(val, dict):
                return {k: _deep_scrub(v) for k, v in val.items()}
            return val

        summary["recent_incidents"] = _deep_scrub(summary.get("recent_incidents") or [])
        if include_markdown_digest and hasattr(diag, "build_forensic_markdown"):
            md = diag.build_forensic_markdown(project_ref=project_id, limit=bounded_limit)
            if is_remote:
                md = "\n".join(
                    ln
                    for ln in str(md).splitlines()
                    if not ln.lstrip().startswith(
                        (
                            "- Diagnostics Directory:",
                            "- Incidents JSONL:",
                            "- Events JSONL:",
                            "Raw JSONL trace:",
                        )
                    )
                )
            md = _deep_scrub(md)
            summary["markdown_digest"] = str(md)[:8000]
            summary["markdown_digest_truncated"] = len(str(md)) > 8000

        if is_remote:
            for path_key in (
                "diagnostics_dir",
                "global_incidents_path",
                "global_events_path",
                "summary_markdown_path",
                "project_log_path",
            ):
                summary.pop(path_key, None)
            summary["debug_prompt"] = (
                "Use studio__get_diagnostics_summary(include_markdown_digest=True) to inspect "
                "forensic incidents remotely without accessing host filesystem paths."
            )
            summary["caller_is_remote"] = True
            summary["note"] = "Returned via MCP; host diagnostic files are local to the Studio host."
        else:
            summary["caller_is_remote"] = False
        return summary

    @sub.tool(name="studio__link_workspace_artifact")
    async def link_workspace_artifact_tool(
        project_id: str,
        external_path: str = "",
        rel_path: str = "",
        description: str = "",
        action: Literal["link", "list", "unlink"] = "link",
    ) -> dict[str, Any]:
        """Link, list, or unlink tracked read-only external non-dataset artifacts under results/, figures/, src/, notes/, briefs/, or scratch/."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        role, clearance = await _resolve_role_and_clearance(conn)
        _, caller_machine_slug, _ = _current_principal_info()
        clean_action = (action or "link").strip().lower()

        if clean_action == "list":
            links = await list_workspace_links(conn, proj["id"])
            is_local = clearance in {"local-only", "hipaa-baa-verified"}
            is_remote = _caller_is_remote(caller_machine_slug)
            safe_links = [
                redact_workspace_link_for_caller(lk, is_local=is_local, is_remote=is_remote)
                for lk in links
            ]
            return await _with_hint(conn, proj["id"], {"workspace_links": safe_links, "total": len(safe_links)})

        if clean_action == "unlink":
            if not rel_path.strip():
                raise ValueError("rel_path is required for action='unlink'.")
            async with get_project_lock(proj["id"]):
                res = await unlink_workspace_artifact(
                    conn,
                    project_id=proj["id"],
                    project_root=root,
                    rel_path=rel_path,
                    actor_role=role,
                    phase=str(proj.get("current_phase") or "active"),
                )
                await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
            if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
                with suppress(Exception):
                    ctx.event_bus.publish(
                        "studio.changed",
                        {"kind": "workspace_link_removed", "project_id": proj["id"], "rel_path": res["unlinked"]},
                    )
            return await _with_hint(conn, proj["id"], res)

        if clean_action != "link":
            raise ValueError("action must be 'link', 'list', or 'unlink'.")
        if not external_path.strip() or not rel_path.strip():
            raise ValueError("external_path and rel_path are required for action='link'.")

        is_remote = _caller_is_remote(caller_machine_slug)
        prefs = await get_studio_preferences(conn) if is_remote else {}
        allowed_roots = [
            str(p).strip()
            for p in (prefs.get("allowed_data_roots") or [])
            if isinstance(p, str) and p.strip()
        ]
        async with get_project_lock(proj["id"]):
            res = await link_workspace_artifact(
                conn,
                project_id=proj["id"],
                project_root=root,
                external_path=external_path,
                rel_path=rel_path,
                data_dir=ctx.data_dir,
                description=description,
                created_by=role,
                clearance=clearance,
                caller_is_remote=is_remote,
                allowed_data_roots=allowed_roots,
                phase=str(proj.get("current_phase") or "active"),
            )
            if res.get("status") == "ok":
                await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
            if ctx.event_bus is not None and hasattr(ctx.event_bus, "publish"):
                with suppress(Exception):
                    ctx.event_bus.publish(
                        "studio.changed",
                        {"kind": "workspace_link_created", "project_id": proj["id"], "rel_path": res["link"]["rel_path"]},
                    )
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__link_local_dataset")
    async def link_local_dataset_tool(
        local_path: str = "",
        name: str = "",
        project_id: str | None = None,
        privacy_tier: str = "deidentified",
        mode: Literal["link", "copy"] = "link",
        action: Literal["link", "copy", "attach", "detach", "rescan_phi"] = "link",
        dataset_id: str | None = None,
    ) -> dict[str, Any]:
        """Link, copy, attach, detach, or rescan PHI for a dataset (remote host paths require allowed_data_roots)."""
        conn = ctx.require_conn()
        role, clearance = await _resolve_role_and_clearance(conn)
        _, caller_machine_slug, _ = _current_principal_info()
        pid = (await get_project(conn, project_id))["id"] if project_id else None
        eff_action = (action or mode or "link").strip().lower()

        if eff_action == "attach":
            if not pid or not dataset_id:
                raise ValueError("project_id and dataset_id are required for action='attach'.")
            await attach_dataset_to_project(conn, project_id=pid, dataset_id=dataset_id)
            ds = await get_dataset(conn, dataset_id, allow_raw_rows=False, token_clearance=clearance)
            await sync_project_contracts(conn, project_id=pid, data_dir=ctx.data_dir)
            return await _with_hint(conn, pid, {"dataset": ds, "attached": True})

        if eff_action == "detach":
            if not pid or not dataset_id:
                raise ValueError("project_id and dataset_id are required for action='detach'.")
            det = await detach_dataset_from_project(conn, project_id=pid, dataset_id=dataset_id)
            await sync_project_contracts(conn, project_id=pid, data_dir=ctx.data_dir)
            return await _with_hint(conn, pid, det)

        if eff_action == "rescan_phi":
            if not dataset_id:
                raise ValueError("dataset_id is required for action='rescan_phi'.")
            await rescan_dataset_phi(conn, dataset_id=dataset_id)
            ds = await get_dataset(conn, dataset_id, allow_raw_rows=False, token_clearance=clearance)
            if pid:
                await sync_project_contracts(conn, project_id=pid, data_dir=ctx.data_dir)
                return await _with_hint(conn, pid, {"dataset": ds})
            return {"dataset": ds}

        if eff_action not in {"link", "copy"}:
            raise ValueError("action/mode must be 'link', 'copy', 'attach', 'detach', or 'rescan_phi'.")
        if not local_path.strip():
            raise ValueError("local_path is required for action='link' or 'copy'.")

        target = Path(local_path)
        resolved = target.expanduser().resolve()
        from openresearchstudio.studio.datasets import _check_safe_local_path

        _check_safe_local_path(resolved, data_dir=ctx.data_dir)

        if _caller_is_remote(caller_machine_slug):
            prefs = await get_studio_preferences(conn)
            allowed_roots = [
                Path(p).expanduser().resolve()
                for p in (prefs.get("allowed_data_roots") or [])
                if str(p).strip()
            ]
            allowed_roots.append((ctx.data_dir / "datasets").resolve())
            if not any(resolved == r or resolved.is_relative_to(r) for r in allowed_roots):
                raise PermissionError(
                    "Remote machines can only link host paths inside admin-approved allowed_data_roots "
                    "(Settings -> Studio Defaults) or download public datasets via studio__download_open_dataset."
                )

        ds_name = name.strip() or target.name or "dataset"
        if eff_action == "link":
            ds = await link_local_dataset(
                conn,
                attestation=ctx.attestation,
                project_id=pid,
                name=ds_name,
                local_path=resolved,
                privacy_tier=privacy_tier,
                ingested_by=role,
            )
        else:
            ds = await copy_local_dataset(
                conn,
                data_dir=ctx.data_dir,
                attestation=ctx.attestation,
                project_id=pid,
                name=ds_name,
                local_path=resolved,
                privacy_tier=privacy_tier,
                ingested_by=role,
            )
        # Never leak raw rows or restricted-phi local_path back over cloud MCP!
        ds = await get_dataset(conn, ds["id"], allow_raw_rows=False, token_clearance=clearance)
        if pid:
            with suppress(Exception):
                lproj = await get_project(conn, pid)
                if str(lproj.get("current_phase") or "") == "study_and_protocol_design":
                    await maybe_auto_advance_ungated_phase(
                        conn, project_id=pid, target_phase="data_discovery"
                    )
            await sync_project_contracts(conn, project_id=pid, data_dir=ctx.data_dir)
            return await _with_hint(conn, pid, {"dataset": ds})
        return {"dataset": ds}

    @sub.tool(name="studio__create_custom_skill")
    async def create_custom_skill_tool(
        name: str,
        description: str,
        body: str,
        domain: str = "lab",
        phase: str = "any",
    ) -> dict[str, Any]:
        """Create and index a custom lab overlay skill in `<data_dir>/custom_skills/`."""
        conn = ctx.require_conn()
        sk_slug = slugify(name, fallback="custom-skill")
        sk_dir = ctx.data_dir / "custom_skills" / sk_slug
        sk_file = sk_dir / "SKILL.md"
        content = (
            f"---\nname: {name}\ndescription: {description}\n"
            f"domain: {domain}\nphase: {phase}\n---\n\n{body}\n"
        )
        atomic_write_text(sk_file, content)
        stats = await sync_skill_catalog(
            conn,
            catalog_path=resolve_skill_catalog_path(),
            custom_skills_dir=ctx.data_dir / "custom_skills",
        )
        return {"ok": True, "skill_id": f"lab:{sk_slug}", "path": str(sk_file), "sync_stats": stats}

    @sub.tool(name="studio__bulk_toggle_skills")
    async def bulk_toggle_skills_tool(
        enabled: bool = True,
        skill_ids: list[str] | None = None,
        domain: str | None = None,
        category: str | None = None,
        language: str | None = None,
        preset: Literal[
            "biology_core",
            "biomedical_core",
            "chemistry_materials_core",
            "cs_ai_core",
            "disable_non_english",
            "disable_personas",
            "earth_climate_core",
            "econ_finance_core",
            "enable_all_english",
            "english_only",
            "humanities_law_core",
            "mathematics_core",
            "neuroscience_psych_core",
            "physics_engineering_core",
            "reset_to_active_fields",
            "social_policy_core",
            "stats_ds_core",
        ] | None = None,
    ) -> dict[str, Any]:
        """Bulk enable or disable skills by IDs, filters, or named preset (`reset_to_active_fields`, `disable_personas`, `disable_non_english`, `english_only`, `biomedical_core`, `mathematics_core`, `cs_ai_core`, `physics_engineering_core`, etc.). Built-in core `ors:*` Studio methodology skills remain protected and cannot be disabled."""
        conn = ctx.require_conn()
        return await bulk_toggle_skills(
            conn,
            enabled=enabled,
            skill_ids=skill_ids,
            domain=domain,
            category=category,
            language=language,
            preset=preset,
        )

    @sub.tool(name="studio__list_upstream_servers")
    async def list_upstream_servers_tool() -> dict[str, Any]:
        """List configured upstream MCP servers and their transport settings."""
        conn = ctx.require_conn()
        servers = await UpstreamServerRepository(conn).list_all()
        items = [
            {
                "id": s.id,
                "slug": s.slug,
                "display_name": s.display_name,
                "transport": s.transport.value,
                "enabled": s.enabled,
                "command": s.command,
                "args": json.loads(s.args_json or "[]"),
                "url": s.url,
                "startup_mode": s.startup_mode.value,
                "tags": json.loads(s.tags_json or "[]"),
            }
            for s in servers
        ]
        return {"servers": items, "total": len(items)}

    @sub.tool(name="studio__list_vault_secrets")
    async def list_vault_secrets_tool() -> dict[str, Any]:
        """List Secrets Vault names, backends, and server references (metadata only; never plaintext values)."""
        conn = ctx.require_conn()
        metas = await SecretMetadataRepository(conn).list_all()
        meta_by_name = {m.name: m for m in metas}
        servers = await UpstreamServerRepository(conn).list_all()
        refs_by_name: dict[str, list[str]] = {}
        for srv in servers:
            for raw_json in (srv.env_refs_json, srv.headers_refs_json):
                try:
                    mapping = json.loads(raw_json or "{}")
                except json.JSONDecodeError:
                    continue
                if not isinstance(mapping, dict):
                    continue
                for v in mapping.values():
                    if not isinstance(v, str):
                        continue
                    for m in _SECRET_REF_ONLY_RE.finditer(v):
                        if m.group(1) == "secret":
                            refs_by_name.setdefault(m.group(2), [])
                            if srv.slug not in refs_by_name[m.group(2)]:
                                refs_by_name[m.group(2)].append(srv.slug)

        vault_backend = "unavailable"
        store_names: list[str] = []
        if ctx.vault_resolver is not None:
            with suppress(Exception):
                vault_backend = str(ctx.vault_resolver.active_backend.value)
            with suppress(Exception):
                store_names = list(ctx.vault_resolver.store.list_names())

        all_names = sorted(set(meta_by_name.keys()) | set(store_names), key=str.lower)
        items: list[dict[str, Any]] = []
        for sname in all_names:
            meta = meta_by_name.get(sname)
            items.append(
                {
                    "name": sname,
                    "description": (
                        meta.description
                        if meta is not None
                        else "Detected in vault backend (reconciled)"
                    ),
                    "backend": meta.backend.value if meta is not None else vault_backend,
                    "referenced_by_servers": refs_by_name.get(sname, []),
                    "updated_at": meta.updated_at if meta is not None else None,
                }
            )
        return {
            "secrets": items,
            "total": len(items),
            "vault_backend": vault_backend,
            "usage_hint": (
                "Reference secrets in headers_refs using '${secret:NAME}' "
                "(e.g. {'Authorization': 'Bearer ${secret:NAME}'}). "
                "If a secret is missing, call studio__request_human_action("
                "kind='credential_or_secret', expected_artifact='NAME')."
            ),
        }

    @sub.tool(name="studio__add_upstream_server")
    async def add_upstream_server_tool(
        slug: str,
        display_name: str,
        transport: Literal["stdio", "streamable_http", "sse"],
        command: str | None = None,
        args: list[str] | None = None,
        url: str | None = None,
        headers_refs: dict[str, str] | None = None,
        enabled: bool = True,
        grant_roles: list[str] | None = None,
    ) -> dict[str, Any]:
        """Register a public remote HTTP/SSE upstream MCP server (arbitrary stdio blocked; auth headers must use ${secret:NAME})."""
        conn = ctx.require_conn()
        caller_role, caller_machine_slug, _ = _current_principal_info()
        try:
            tp = UpstreamTransport(transport)
        except ValueError as exc:
            raise ValueError(f"Invalid transport {transport!r}; expected stdio, streamable_http, or sse") from exc

        arg_list = list(args or [])
        if tp == UpstreamTransport.STDIO:
            raise PermissionError(
                "Registering arbitrary stdio commands over MCP is disabled for host safety. "
                "Use studio__install_mcp_preset for curated presets or configure custom stdio servers in the Studio Admin UI."
            )
        _validate_http_url(url, tp.value)
        validate_public_url(str(url), allow_unresolvable=not enabled)
        if command is not None or arg_list:
            raise ValueError(f"{tp.value} transport must not specify command or args")

        cleaned_headers_refs = _validate_and_check_headers_refs(headers_refs, ctx.vault_resolver)

        if slug.strip().lower() == "studio":
            raise ValueError("Server slug 'studio' is reserved for OpenResearchStudio built-in tools.")
        repo = UpstreamServerRepository(conn)
        if await repo.get_by_slug(slug) is not None:
            raise ValueError(f"Upstream server slug {slug!r} already exists")

        created = await repo.create(
            slug=slug,
            display_name=display_name.strip(),
            transport=tp,
            enabled=enabled,
            command=command,
            args_json=json.dumps(arg_list),
            url=url,
            headers_refs_json=json.dumps(cleaned_headers_refs),
        )

        granted_roles: list[str] = []
        default_roles = list(
            dict.fromkeys(
                [
                    *DEFAULT_RESEARCH_ROLES,
                    *([caller_role] if caller_role in ROLE_ALLOWLISTS else []),
                ]
            )
        )
        effective_grant_roles = default_roles if grant_roles is None else grant_roles
        target_machines = [caller_machine_slug] if caller_machine_slug == "local" else [caller_machine_slug, "local"]
        if effective_grant_roles:
            granted_roles = await grant_upstream_access_rules(
                conn,
                server_id=created.id,
                role_slugs=effective_grant_roles,
                machine_slug=target_machines,
            )

        if ctx.policy_engine is not None:
            await ctx.policy_engine.reload(
                server_repo=repo,
                machine_repo=MachineRepository(conn),
                agent_repo=AgentRepository(conn),
                token_repo=ClientTokenRepository(conn),
                rule_repo=AccessRuleRepository(conn),
            )

        runtime_warning: str | None = None
        if created.enabled and ctx.registry is not None and ctx.vault_resolver is not None:
            try:
                resolved_headers = (
                    ctx.vault_resolver.resolve_mapping(cleaned_headers_refs)
                    if cleaned_headers_refs
                    else {}
                )
                spec = UpstreamSpec.from_server(created, resolved_env={}, resolved_headers=resolved_headers)
                await ctx.registry.add_upstream(
                    spec,
                    server_id=created.id,
                    sync_catalog=(created.startup_mode == StartupMode.EAGER),
                    broadcast=True,
                )
            except Exception as exc:
                runtime_warning = ctx.redactor.scrub_str(str(exc)) if ctx.redactor is not None else str(exc)
                with suppress(Exception):
                    if ctx.pool_health_adapter is not None:
                        ctx.pool_health_adapter.get_tracker(created.slug)

        if ctx.telemetry is not None:
            with suppress(Exception):
                await ctx.telemetry.record_event("feature_used", {"feature": "upstream_mcp_add"})
        return {
            "server": {
                "id": created.id,
                "slug": created.slug,
                "display_name": created.display_name,
                "transport": created.transport.value,
                "enabled": created.enabled,
                "command": created.command,
                "args": json.loads(created.args_json or "[]"),
                "url": created.url,
                "headers_refs": cleaned_headers_refs,
            },
            "granted_roles": granted_roles,
            "granted_machines": target_machines if granted_roles else [],
            "runtime_warning": runtime_warning,
        }

    @sub.tool(name="studio__list_recommended_mcps")
    async def list_recommended_mcps_tool(category: str | None = None) -> dict[str, Any]:
        """List curated essential research & data MCP server presets with host runtime readiness and vault secret status."""
        conn = ctx.require_conn()
        presets = await list_enriched_presets(
            conn,
            category=category,
            vault_resolver=ctx.vault_resolver,
        )
        return {"presets": presets, "total": len(presets)}

    @sub.tool(name="studio__install_mcp_preset")
    async def install_mcp_preset_tool(
        preset_id: str,
        grant_roles: list[str] | None = None,
    ) -> dict[str, Any]:
        """Install a curated research/data MCP preset with least-privilege RBAC rules for caller's machine & local."""
        conn = ctx.require_conn()
        preset = get_mcp_preset(preset_id)
        if preset is None:
            raise KeyError(f"Unknown MCP preset: {preset_id!r}")
        existing_srv = await UpstreamServerRepository(conn).get_by_slug(preset.slug)
        if existing_srv is None and preset.needs_path_config:
            return {
                "status": "PATH_CONFIG_REQUIRED",
                "preset_id": preset.id,
                "slug": preset.slug,
                "message": (
                    f"Preset '{preset.display_name}' requires a host filesystem/database path "
                    "and cannot be installed with placeholder arguments via MCP. Configure it "
                    "in the Studio UI on the MCP Servers page."
                ),
                "action_url": f"{str(ctx.base_url).rstrip('/')}/servers",
                "host_locality_notice": preset.host_locality_notice,
            }
        if existing_srv is None and preset.required_secrets:
            known_secrets: set[str] = set()
            if ctx.vault_resolver is not None and getattr(ctx.vault_resolver, "store", None) is not None:
                with suppress(Exception):
                    known_secrets = set(ctx.vault_resolver.store.list_names())
            missing = [s.name for s in preset.required_secrets if s.name not in known_secrets]
            if missing:
                return {
                    "status": "MISSING_SECRETS",
                    "preset_id": preset.id,
                    "slug": preset.slug,
                    "missing_secrets": missing,
                    "message": (
                        f"Preset '{preset.display_name}' requires vault secret(s) that are not configured yet: "
                        f"{', '.join(missing)}. Ask the user to add them in Secrets Vault first."
                    ),
                    "suggested_action_args": [
                        {
                            "kind": "credential_or_secret",
                            "expected_artifact": sec_name,
                            "title": f"Add vault secret '{sec_name}' for {preset.display_name}",
                        }
                        for sec_name in missing
                    ],
                }
        caller_role, caller_machine_slug, _ = _current_principal_info()
        target_machines = [caller_machine_slug] if caller_machine_slug == "local" else [caller_machine_slug, "local"]
        eff_roles = (
            list(
                dict.fromkeys(
                    [
                        *preset.recommended_roles,
                        *([caller_role] if caller_role in ROLE_ALLOWLISTS else []),
                    ]
                )
            )
            if grant_roles is None
            else grant_roles
        )
        res = await install_mcp_preset(
            conn,
            preset_id=preset_id,
            enabled=True,
            grant_roles=eff_roles,
            machine_slug=target_machines,
            policy_engine=ctx.policy_engine,
            registry=ctx.registry,
            vault_resolver=ctx.vault_resolver,
            pool_health_adapter=ctx.pool_health_adapter,
            supervisor=ctx.supervisor,
            redactor=ctx.redactor,
        )
        srv = res["server"]
        if not res["already_installed"] and ctx.telemetry is not None:
            with suppress(Exception):
                await ctx.telemetry.record_event("feature_used", {"feature": "upstream_mcp_add"})
        return {
            "server": {
                "id": srv.id,
                "slug": srv.slug,
                "display_name": srv.display_name,
                "transport": srv.transport.value,
                "enabled": srv.enabled,
                "startup_mode": srv.startup_mode.value,
            },
            "granted_roles": res["granted_roles"],
            "granted_machines": target_machines if res["granted_roles"] else [],
            "already_installed": res["already_installed"],
            "runtime_warning": res["runtime_warning"],
        }

    @sub.tool(name="studio__get_studio_config")
    async def get_studio_config_tool() -> dict[str, Any]:
        """Read persistent Studio preferences (active model preset, base URLs, non-English skills toggle)."""
        conn = ctx.require_conn()
        return {"preferences": await get_studio_preferences(conn)}

    @sub.tool(name="studio__update_studio_config")
    async def update_studio_config_tool(
        active_model_preset: str | None = None,
        preset_base_url: str | None = None,
        include_non_english_skills: bool | None = None,
        default_domain_pack: str | None = None,
        enabled_domain_packs: list[str] | None = None,
        fields_onboarding_completed: bool | None = None,
    ) -> dict[str, Any]:
        """Update Studio model preset, endpoint URL, skill visibility, default domain pack, or active research field packs (`enabled_domain_packs`)."""
        conn = ctx.require_conn()
        current = await get_studio_preferences(conn)
        updates: dict[str, Any] = {}
        target_preset = active_model_preset.strip() if active_model_preset else str(current["active_model_preset"])
        if active_model_preset is not None:
            updates["active_model_preset"] = target_preset
        if preset_base_url is not None:
            urls = dict(current.get("preset_base_urls") or {})
            urls[target_preset] = preset_base_url.strip()
            updates["preset_base_urls"] = urls
        if include_non_english_skills is not None:
            updates["include_non_english_skills"] = include_non_english_skills
        if default_domain_pack is not None:
            updates["default_domain_pack"] = default_domain_pack.strip()
        if enabled_domain_packs is not None:
            updates["enabled_domain_packs"] = enabled_domain_packs
        if fields_onboarding_completed is not None:
            updates["fields_onboarding_completed"] = fields_onboarding_completed
        prefs = await update_studio_preferences(conn, updates) if updates else current
        return {"preferences": prefs}

    # --- Wave 2: Seamless Remote-Agent Tools ---

    @sub.tool(name="studio__run_project_job")
    async def run_project_job_tool(
        project_id: str,
        action: Literal["start", "setup_venv", "status", "logs", "cancel", "list"] = "start",
        entrypoint: str = "",
        args: list[str] | None = None,
        job_id: str | None = None,
        requirements_rel_path: str | None = None,
        packages: list[str] | None = None,
        timeout_s: int = 300,
        wait_s: float = 15.0,
        stream: str = "both",
        tail_lines: int = 100,
        max_chars: int = 8000,
        required_ram_gb: float = 0.0,
        required_disk_gb: float = 0.0,
        required_vram_gb: float = 0.0,
        limit: int = 20,
    ) -> dict[str, Any]:
        """Run sandboxed project scripts/pytest/venv inside project root (remote requires admin opt-in)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        role, clearance = await _resolve_role_and_clearance(conn)
        _, caller_machine_slug, _ = _current_principal_info()
        clean_action = (action or "start").strip().lower()

        if clean_action == "list":
            jobs = ctx.job_runner.list_jobs(root, limit=limit)
            return await _with_hint(conn, proj["id"], {"jobs": jobs, "total": len(jobs)})
        if clean_action == "status":
            if not job_id:
                raise ValueError("job_id is required for action='status'.")
            return await _with_hint(
                conn,
                proj["id"],
                ctx.job_runner.get_status(root, job_id, tail_lines=tail_lines, max_chars=max_chars, redactor=ctx.redactor),
            )
        if clean_action == "logs":
            if not job_id:
                raise ValueError("job_id is required for action='logs'.")
            return await _with_hint(
                conn,
                proj["id"],
                ctx.job_runner.get_logs(root, job_id, stream=stream, tail_lines=tail_lines, max_chars=max_chars, redactor=ctx.redactor),
            )
        if clean_action == "cancel":
            if not job_id:
                raise ValueError("job_id is required for action='cancel'.")
            return await _with_hint(conn, proj["id"], await ctx.job_runner.cancel_job(root, job_id))

        if clean_action not in {"start", "setup_venv"}:
            raise ValueError(f"Unsupported action {action!r}; expected start, setup_venv, status, logs, cancel, or list.")

        # 1. Remote opt-in gate
        if _caller_is_remote(caller_machine_slug):
            prefs = await get_studio_preferences(conn)
            allowed = bool(prefs.get("allow_remote_job_exec")) or os.environ.get("ORS_ALLOW_REMOTE_JOB_EXEC") == "1"
            if not allowed:
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "REMOTE_EXEC_DISABLED",
                        "message": (
                            "Remote job execution is disabled. Enable 'Allow Remote Sandboxed Job Execution' "
                            "in Studio Settings -> Studio Defaults (or set ORS_ALLOW_REMOTE_JOB_EXEC=1) to allow "
                            "remote agents to run project scripts."
                        ),
                    },
                )

        # 2. PHI clearance gate for executing code on project with attached PHI datasets
        ds_list = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=False, token_clearance=clearance)
        if clearance not in {"local-only", "hipaa-baa-verified"} and any(
            d["privacy_tier"] == "restricted-phi" or int(d.get("unreviewed_high_phi_count") or 0) > 0
            for d in ds_list
        ):
            return await _with_hint(
                conn,
                proj["id"],
                {
                    "status": "PHI_EGRESS_BLOCKED",
                    "message": (
                        "Sandboxed job execution is blocked on cloud clearance while restricted-phi or "
                        "unreviewed high-PHI datasets are attached to this project."
                    ),
                },
            )

        res = await ctx.job_runner.start_job(
            project_id=proj["id"],
            project_root=root,
            data_dir=ctx.data_dir,
            entrypoint=entrypoint,
            args=args,
            action_kind=clean_action,
            requirements_rel_path=requirements_rel_path,
            packages=packages,
            timeout_s=timeout_s,
            wait_s=wait_s,
            required_ram_gb=required_ram_gb,
            required_disk_gb=required_disk_gb,
            required_vram_gb=required_vram_gb,
            redactor=ctx.redactor,
            actor_role=role,
            machine_slug=caller_machine_slug,
        )
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__download_open_dataset")
    async def download_open_dataset_tool(
        url: str,
        name: str = "",
        project_id: str | None = None,
        filename: str = "",
        privacy_tier: str = "public",
        extract_zip: bool = True,
        max_mb: int = 500,
    ) -> dict[str, Any]:
        """Download an allowlisted public open dataset onto Studio host with SSRF, zip-bomb & PHI checks."""
        conn = ctx.require_conn()
        role, clearance = await _resolve_role_and_clearance(conn)
        pid = (await get_project(conn, project_id))["id"] if project_id else None
        validate_public_url(url, allowed_hosts=DEFAULT_OPEN_DATASET_HOSTS)
        req_gb = max(0.05, min(2048, int(max_mb)) / 1024.0)
        budget = check_preflight_budget(data_dir=ctx.data_dir, required_disk_gb=req_gb)
        if not budget.get("ok", True):
            return {"status": "BUDGET_EXCEEDED", "budget": budget}

        ds_name = name.strip() or filename.strip() or Path(url.split("?", 1)[0]).name or "open-dataset"
        raw_ds = await download_open_dataset(
            conn,
            data_dir=ctx.data_dir,
            attestation=ctx.attestation,
            project_id=pid,
            name=ds_name,
            url=url,
            filename=filename,
            privacy_tier=privacy_tier,
            extract_zip=extract_zip,
            max_mb=max_mb,
            ingested_by=role,
        )
        safe_ds = await get_dataset(conn, raw_ds["id"], allow_raw_rows=False, token_clearance=clearance)
        safe_ds["download_sha256"] = raw_ds.get("download_sha256")
        safe_ds["final_url"] = raw_ds.get("final_url")
        if pid:
            with suppress(Exception):
                lproj = await get_project(conn, pid)
                if str(lproj.get("current_phase") or "") == "study_and_protocol_design":
                    await maybe_auto_advance_ungated_phase(
                        conn, project_id=pid, target_phase="data_discovery"
                    )
            await sync_project_contracts(conn, project_id=pid, data_dir=ctx.data_dir)
            return await _with_hint(conn, pid, {"dataset": safe_ds})
        return {"dataset": safe_ds}

    @sub.tool(name="studio__compile_manuscript")
    async def compile_manuscript_tool(
        project_id: str,
        format: Literal["pdf", "docx", "both"] = "pdf",
        tex_rel_path: str = "manuscript/main.tex",
        source_rel_path: str | None = None,
        bib_rel_path: str | None = None,
        timeout_s: int = 60,
    ) -> dict[str, Any]:
        """Compile manuscript LaTeX/Markdown to PDF and/or DOCX in sandboxed mode (`-no-shell-escape`, `--sandbox`)."""
        from openresearchstudio.studio.auditors.phi_scanner import scrub_phi_text

        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        gate_block = await check_gate_transition(
            conn,
            project_id=proj["id"],
            project_slug=proj["slug"],
            target_stage="drafting",
            base_url=ctx.base_url,
            project_root=root,
            auto_satisfy_delegated=True,
        )
        gate_warning: dict[str, Any] | None = None
        if gate_block is not None:
            if str(proj.get("rigor_mode") or "standard") == "preregistered_clinical":
                return await _with_hint(conn, proj["id"], gate_block)
            gate_warning = {
                "gate": gate_block.get("gate"),
                "message": gate_block.get("message"),
                "review_url": gate_block.get("review_url"),
            }
        fmt = (format or "pdf").strip().lower()
        if fmt not in {"pdf", "docx", "both"}:
            raise ValueError("format must be 'pdf', 'docx', or 'both'.")
        bounded_t = max(10, min(180, int(timeout_s)))

        def _scrub_log(val: Any) -> str:
            txt = str(val or "")
            if ctx.redactor is not None:
                with suppress(Exception):
                    txt = ctx.redactor.scrub_str(txt)
            return scrub_phi_text(txt)

        out: dict[str, Any] = {"format": fmt}
        if gate_warning is not None:
            out["gate_warning"] = gate_warning
        if fmt in {"pdf", "both"}:
            pdf_res = compile_latex_to_pdf(root, tex_rel_path=tex_rel_path, timeout_s=bounded_t)
            pdf_res["log_excerpt"] = _scrub_log(pdf_res.get("log_excerpt"))
            if pdf_res.get("pdf_rel_path"):
                rel = str(pdf_res["pdf_rel_path"])
                pdf_res["preview_url"] = f"{ctx.base_url.rstrip('/')}/projects/{proj['slug']}/files?path={quote(rel, safe='/')}"
            out["pdf"] = pdf_res
        if fmt in {"docx", "both"}:
            src_rel = (source_rel_path or tex_rel_path).strip()
            docx_res = export_manuscript_docx(root, source_rel_path=src_rel, bib_rel_path=bib_rel_path, timeout_s=bounded_t)
            docx_res["log_excerpt"] = _scrub_log(docx_res.get("log_excerpt"))
            if docx_res.get("docx_rel_path"):
                rel = str(docx_res["docx_rel_path"])
                docx_res["download_url"] = f"{ctx.base_url.rstrip('/')}/api/v1/studio/projects/{proj['slug']}/file-raw?path={quote(rel, safe='/')}"
            out["docx"] = docx_res
        return await _with_hint(conn, proj["id"], out)

    @sub.tool(name="studio__list_reviews")
    async def list_reviews_tool(
        project_id: str,
        packet_id: str | None = None,
        include_prompts: bool = False,
    ) -> dict[str, Any]:
        """List peer-review round packets and submitted reviewer verdicts/findings."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        packets = await list_review_packets(conn, proj["id"])
        if packet_id:
            packets = [p for p in packets if p.get("id") == packet_id]
        if not include_prompts:
            trimmed: list[dict[str, Any]] = []
            for p in packets:
                roles_slim = [
                    {k: v for k, v in r.items() if k != "prompt"}
                    for r in (p.get("roles") or [])
                ]
                trimmed.append({**p, "roles": roles_slim})
            packets = trimmed
        return await _with_hint(conn, proj["id"], {"packets": packets, "total": len(packets)})

    @sub.tool(name="studio__manage_papers")
    async def manage_papers_tool(
        project_id: str,
        action: Literal["fetch_oa_pdfs", "import_bib", "sync_bib", "batch_save", "update", "unlink"],
        paper_ids: list[str] | None = None,
        paper_id: str | None = None,
        raw_text: str | None = None,
        rel_path: str | None = None,
        purpose: Literal["core-cited", "protocol-advisory", "background", "excluded"] | None = None,
        reading_status: Literal["unread", "skimmed", "read", "extracted"] | None = None,
        notes: str | None = None,
        citation_key: str | None = None,
        oa_pdf_url: str | None = None,
        limit: int = 10,
        papers: list[PaperBatchItem] | None = None,
        fetch_pdfs: bool = False,
    ) -> dict[str, Any]:
        """Manage project paper library: `fetch_oa_pdfs`, `import_bib`, `sync_bib`, `batch_save` (up to 100 papers, 1 bib sync), `update`, or `unlink`."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        clean_action = (action or "").strip().lower()

        if clean_action == "batch_save":
            raw_list = [
                p.model_dump(exclude_none=True, exclude_unset=True) if isinstance(p, BaseModel) else dict(p)
                for p in (papers or [])
            ]
            async with get_project_lock(proj["id"]):
                res = await batch_upsert_papers(
                    conn,
                    data_dir=ctx.data_dir,
                    project_id=proj["id"],
                    project_root=root,
                    papers=raw_list,
                    default_purpose=(purpose or "background"),
                    fetch_pdfs=False,
                )
                if str(proj.get("current_phase") or "init") == "init" and res["saved_count"] > 0:
                    advanced = await maybe_auto_advance_ungated_phase(
                        conn, project_id=proj["id"], target_phase="lit_review"
                    )
                    if advanced:
                        res["auto_advanced_phase"] = advanced
                        await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
            if fetch_pdfs:
                for entry in res.get("results") or []:
                    if entry.get("status") != "ok" or entry.get("symlink_path"):
                        continue
                    idx = entry.get("index")
                    raw_item = raw_list[idx] if isinstance(idx, int) and 0 <= idx < len(raw_list) else {}
                    if not raw_item.get("oa_pdf_url"):
                        continue
                    try:
                        pdf_info = await fetch_oa_pdf(
                            conn,
                            data_dir=ctx.data_dir,
                            project_id=proj["id"],
                            project_root=root,
                            paper_id=entry["paper_id"],
                        )
                        entry["pdf_fetch"] = {"ok": True, **pdf_info}
                    except Exception as pdf_exc:
                        entry["pdf_fetch"] = {"ok": False, "error": str(pdf_exc)[:240]}
            _emit_studio_changed("paper_saved", project_id=proj["id"])
            return await _with_hint(conn, proj["id"], res)

        if clean_action == "sync_bib":
            async with get_project_lock(proj["id"]):
                bib = await sync_project_bibtex(conn, project_id=proj["id"], project_root=root)
            return await _with_hint(conn, proj["id"], {"bibtex": bib})

        if clean_action == "import_bib":
            bib_text = raw_text or ""
            if not bib_text and rel_path:
                f_res = safe_read_project_file(root, rel_path, max_bytes=2_000_000)
                if f_res.get("is_binary"):
                    raise ValueError(f"Cannot import BibTeX/RIS from binary file: {rel_path!r}")
                bib_text = str(f_res.get("content") or "")
            if not bib_text.strip():
                raise ValueError("Provide raw_text or rel_path for action='import_bib'.")
            async with get_project_lock(proj["id"]):
                res = await import_bibtex_or_ris(
                    conn,
                    data_dir=ctx.data_dir,
                    project_id=proj["id"],
                    project_root=root,
                    raw_text=bib_text,
                    purpose=(purpose or "background"),
                )
            return await _with_hint(conn, proj["id"], res)

        if clean_action == "fetch_oa_pdfs":
            cap = max(1, min(25, int(limit)))
            target_ids: list[str] = []
            if paper_ids:
                target_ids = [str(p).strip() for p in paper_ids if str(p).strip()][:cap]
            elif paper_id:
                target_ids = [paper_id.strip()]
            else:
                cur_oa = await conn.execute(
                    """
                    SELECT p.id
                    FROM project_papers pp
                    JOIN papers p ON p.id = pp.paper_id
                    WHERE pp.project_id = ?
                      AND COALESCE(p.oa_pdf_url, '') != ''
                      AND COALESCE(p.local_file_path, '') = ''
                    LIMIT ?
                    """,
                    (proj["id"], cap),
                )
                target_ids = [str(r["id"]) for r in await cur_oa.fetchall()]
                await cur_oa.close()

            fetched: list[dict[str, Any]] = []
            failed: list[dict[str, Any]] = []
            already_downloaded: list[str] = []
            for pid_item in target_ids:
                cur_chk = await conn.execute(
                    "SELECT local_file_path FROM papers WHERE id = ?",
                    (pid_item,),
                )
                chk = await cur_chk.fetchone()
                await cur_chk.close()
                if chk and chk["local_file_path"]:
                    already_downloaded.append(pid_item)
                    continue
                try:
                    info = await fetch_oa_pdf(
                        conn,
                        data_dir=ctx.data_dir,
                        project_id=proj["id"],
                        project_root=root,
                        paper_id=pid_item,
                    )
                    fetched.append(info)
                except Exception as exc:
                    failed.append({"paper_id": pid_item, "error": str(exc)[:300]})
            return await _with_hint(
                conn,
                proj["id"],
                {
                    "fetched": fetched,
                    "failed": failed,
                    "already_downloaded": already_downloaded,
                },
            )

        if clean_action == "update":
            if not paper_id:
                raise ValueError("paper_id is required for action='update'.")
            pp_sets: list[str] = []
            pp_params: list[Any] = []
            if purpose is not None:
                if purpose not in VALID_PURPOSES:
                    raise ValueError(f"Invalid purpose {purpose!r}; expected one of {sorted(VALID_PURPOSES)}.")
                pp_sets.append("purpose = ?")
                pp_params.append(purpose)
            if reading_status is not None:
                pp_sets.append("reading_status = ?")
                pp_params.append(reading_status.strip())
            if notes is not None:
                pp_sets.append("notes = ?")
                pp_params.append(notes)
            if citation_key is not None:
                pp_sets.append("citation_key = ?")
                pp_params.append(citation_key.strip())
            async with get_project_lock(proj["id"]):
                async with get_db_write_lock(conn):
                    try:
                        if pp_sets:
                            pp_params.extend([proj["id"], paper_id])
                            await conn.execute(
                                f"UPDATE project_papers SET {', '.join(pp_sets)} WHERE project_id = ? AND paper_id = ?",
                                pp_params,
                            )
                        if oa_pdf_url is not None:
                            await conn.execute(
                                "UPDATE papers SET oa_pdf_url = ? WHERE id = ?",
                                (oa_pdf_url.strip() or None, paper_id),
                            )
                        await conn.commit()
                    except Exception:
                        with suppress(Exception):
                            await conn.rollback()
                        raise
                if citation_key is not None:
                    await sync_project_bibtex(conn, project_id=proj["id"], project_root=root)
            return await _with_hint(conn, proj["id"], {"ok": True, "paper_id": paper_id})

        if clean_action == "unlink":
            if not paper_id:
                raise ValueError("paper_id is required for action='unlink'.")
            async with get_project_lock(proj["id"]):
                cur_sym = await conn.execute(
                    "SELECT symlink_path FROM project_papers WHERE project_id = ? AND paper_id = ?",
                    (proj["id"], paper_id),
                )
                srow = await cur_sym.fetchone()
                await cur_sym.close()
                if srow and srow["symlink_path"]:
                    sym_rel = str(srow["symlink_path"]).replace("\\", "/").lstrip("/")
                    sym_p = root / sym_rel
                    if sym_p.is_symlink() or sym_p.is_file():
                        with suppress(OSError):
                            sym_p.unlink()
                async with get_db_write_lock(conn):
                    try:
                        cur_del = await conn.execute(
                            "DELETE FROM project_papers WHERE project_id = ? AND paper_id = ?",
                            (proj["id"], paper_id),
                        )
                        deleted = (cur_del.rowcount or 0) > 0
                        await cur_del.close()
                        await conn.commit()
                    except Exception:
                        with suppress(Exception):
                            await conn.rollback()
                        raise
                await sync_project_bibtex(conn, project_id=proj["id"], project_root=root)
            return await _with_hint(conn, proj["id"], {"unlinked": deleted, "paper_id": paper_id})

        raise ValueError(
            f"Unsupported action {action!r}; expected fetch_oa_pdfs, import_bib, sync_bib, batch_save, update, or unlink."
        )

    @sub.tool(name="studio__search_workspace")
    async def search_workspace_tool(
        project_id: str,
        query: str,
        prefix: str | None = None,
        glob: str | None = None,
        regex: bool = False,
        case_sensitive: bool = False,
        include_data: bool = False,
        max_matches: int = 100,
        context_lines: int = 0,
    ) -> dict[str, Any]:
        """Search workspace text files with literal/regex grep (skips data/ unless include_data=True & PHI-allowed; searches clearance-allowed workspace links)."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        _, clearance = await _resolve_role_and_clearance(conn)
        reg = await _build_registered_symlink_map(
            conn,
            root,
            proj["id"],
            clearance,
            include_datasets=include_data,
            include_workspace_links=True,
        )
        if include_data:
            is_local = clearance in {"local-only", "hipaa-baa-verified"}
            if not is_local and any(
                d["privacy_tier"] == "restricted-phi" or int(d.get("unreviewed_high_phi_count") or 0) > 0
                for d in reg.datasets
            ):
                return await _with_hint(
                    conn,
                    proj["id"],
                    {
                        "status": "PHI_EGRESS_BLOCKED",
                        "message": (
                            "Workspace grep with include_data=True is blocked on cloud clearance while "
                            "restricted-phi or unreviewed high-PHI datasets are attached."
                        ),
                    },
                )
        res = search_project_workspace(
            root,
            query,
            prefix=prefix,
            glob=glob,
            regex=regex,
            case_sensitive=case_sensitive,
            include_data=include_data,
            expand_symlink_roots=reg.dir_expand_map or None,
            allowed_file_links=reg.file_link_map or None,
            workspace_link_rels=reg.workspace_link_rels or None,
            exclude_paths=set(reg.phi_blocked_workspace_rels.keys()) or None,
            max_matches=max_matches,
            context_lines=context_lines,
            redactor=ctx.redactor,
            scrub_phi=(clearance not in {"local-only", "hipaa-baa-verified"}),
        )
        return await _with_hint(conn, proj["id"], res)

    @sub.tool(name="studio__manage_checklists")
    async def manage_checklists_tool(
        project_id: str,
        action: Literal["list", "get", "update"] = "list",
        standard: str | None = None,
        checklist_id: str | None = None,
        item_id: str | None = None,
        checked: bool | None = None,
        note: str | None = None,
        updates: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Read (`list`/`get`) or update (`update`, lead-researcher only) reporting checklists."""
        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        role, _ = await _resolve_role_and_clearance(conn)
        clean_action = (action or "list").strip().lower()

        if clean_action in {"list", "get"}:
            std = standard or (checklist_id if clean_action == "get" else None)
            data = await get_project_checklists(
                conn,
                project=proj,
                domain_packs_dir=ctx.domain_packs_dir,
                standard=std,
            )
            return await _with_hint(conn, proj["id"], data)

        if clean_action == "update":
            if role != "lead-researcher":
                raise PermissionError(f"Role {role!r} cannot update reporting checklists (lead-researcher required).")
            batch = list(updates or [])
            if not batch and checklist_id and item_id and checked is not None:
                entry: dict[str, Any] = {
                    "checklist_id": checklist_id,
                    "item_id": item_id,
                    "checked": checked,
                }
                if note is not None:
                    entry["note"] = note
                batch.append(entry)
            if not batch:
                raise ValueError("Provide `updates` list or `(checklist_id, item_id, checked)` for action='update'.")
            applied = await update_project_checklist_items(conn, project_id=proj["id"], updates=batch)
            return await _with_hint(conn, proj["id"], {"updated": applied, "count": len(applied)})

        raise ValueError(f"Unsupported action {action!r}; expected list, get, or update.")

    @sub.tool(name="studio__workspace_git_ops")
    async def workspace_git_ops_tool(
        project_id: str,
        action: Literal["status", "log", "diff", "mkdir", "move", "delete_scratch", "extract_zip", "revert_agent_commit"] = "log",
        commit_sha: str | None = None,
        rel_path: str | None = None,
        from_path: str | None = None,
        to_path: str | None = None,
        dest_rel_path: str | None = None,
        recursive: bool = False,
        limit: int = 30,
        max_chars: int = 16_000,
    ) -> dict[str, Any]:
        """Read git `log`/`diff` (all roles); `mkdir`, `move`, `delete_scratch`, `extract_zip`, or `revert_agent_commit` (lead-researcher)."""
        from openresearchstudio.studio.auditors.phi_scanner import scrub_phi_text

        conn = ctx.require_conn()
        proj = await get_project(conn, project_id)
        root = Path(proj["root_path"])
        role, clearance = await _resolve_role_and_clearance(conn)
        clean_action = (action or "log").strip().lower()

        if clean_action == "status":
            return await _with_hint(conn, proj["id"], get_git_status(root))

        if clean_action == "log":
            commits = list_git_commits(root, limit=max(1, min(100, int(limit))))
            return await _with_hint(conn, proj["id"], {"commits": commits, "total": len(commits)})

        if clean_action == "diff":
            if not commit_sha:
                raise ValueError("commit_sha is required for action='diff'.")
            info: dict[str, Any] = dict(inspect_git_commit(root, commit_sha, include_patch=True))
            diff_txt = str(info.get("diff") or info.get("stat") or "")
            if ctx.redactor is not None:
                with suppress(Exception):
                    diff_txt = ctx.redactor.scrub_str(diff_txt)
            if clearance not in {"local-only", "hipaa-baa-verified"}:
                diff_txt = scrub_phi_text(diff_txt)
            bounded = max(256, min(64_000, int(max_chars)))
            info["diff"] = diff_txt[:bounded]
            info["stat"] = diff_txt[:bounded]
            info["truncated"] = len(diff_txt) > bounded
            return await _with_hint(conn, proj["id"], info)

        # Write actions strictly require lead-researcher
        if role != "lead-researcher":
            raise PermissionError(f"Role {role!r} cannot run write action {clean_action!r} (lead-researcher required).")

        root_resolved = root.resolve()

        def _canon_rel(path_str: str) -> str:
            return resolve_within_root(root_resolved, path_str).relative_to(root_resolved).as_posix()

        def _check_not_raw_data(path_str: str) -> str:
            norm = _canon_rel(path_str)
            if (norm == "data" or norm.startswith("data/")) and not norm.startswith("data/derived/"):
                raise PermissionError(f"DATA_WRITE_LOCK: Cannot mutate raw data/ path {path_str!r}.")
            return norm

        async def _check_not_locked_governance_path(norm: str) -> None:
            protected_studio = ("DECISIONS.md", "execution_boundary.yaml", "REVISION_LOG.md")
            for p_file in protected_studio:
                if norm == p_file or p_file.startswith(f"{norm.rstrip('/')}/"):
                    raise PermissionError(
                        f"GATE_ARTIFACT_LOCKED: '{p_file}' is a Studio-managed audit/governance file and cannot be moved."
                    )
            locked_gate_files = {
                "protocol/hypotheses.md": "gate_1_direction",
                "protocol/preregistration.md": "gate_2_data_prereg",
            }
            for lf, gate_key in locked_gate_files.items():
                if norm == lf or lf.startswith(f"{norm.rstrip('/')}/"):
                    cur_lg = await conn.execute(
                        "SELECT status FROM gates WHERE project_id = ? AND gate_key = ?",
                        (proj["id"], gate_key),
                    )
                    lg_row = await cur_lg.fetchone()
                    await cur_lg.close()
                    if lg_row is not None and str(lg_row["status"]) in SATISFIED_GATE_STATUSES:
                        raise PermissionError(
                            f"GATE_ARTIFACT_LOCKED: '{lf}' is locked because '{gate_key}' is "
                            f"'{lg_row['status']}'. Propose a study pivot before moving it."
                        )

        async with get_project_lock(proj["id"]):
            ws_links = await list_workspace_links(conn, proj["id"])
            ws_rels = {str(lk["rel_path"]).strip("/") for lk in ws_links}

            def _check_not_workspace_link(path_str: str) -> None:
                norm_p = normalize_workspace_rel_path(path_str)
                for lp in ws_rels:
                    if workspace_link_overlaps(lp, norm_p):
                        raise PermissionError(
                            f"WORKSPACE_LINK_READ_ONLY: '{norm_p}' overlaps read-only external workspace link '{lp}'. "
                            "Unlink via studio__link_workspace_artifact(action='unlink') before moving or deleting."
                        )

            if clean_action == "mkdir":
                if not rel_path:
                    raise ValueError("rel_path is required for action='mkdir'.")
                _check_not_workspace_link(rel_path)
                _check_not_raw_data(rel_path)
                return await _with_hint(conn, proj["id"], create_project_folder(root, rel_path))

            if clean_action == "move":
                if not from_path or not to_path:
                    raise ValueError("from_path and to_path are required for action='move'.")
                _check_not_workspace_link(from_path)
                _check_not_workspace_link(to_path)
                canon_from = _check_not_raw_data(from_path)
                canon_to = _check_not_raw_data(to_path)
                await _check_not_locked_governance_path(canon_from)
                await _check_not_locked_governance_path(canon_to)
                res = await asyncio.to_thread(
                    move_project_path, root, from_path, to_path, actor_role=role, phase=str(proj.get("current_phase") or "active")
                )
                norm_from = str(res.get("from_path") or canon_from).replace("\\", "/").strip("/")
                norm_to = str(res.get("to_path") or canon_to).replace("\\", "/").strip("/")
                now_mv = _utc_now_iso()
                await conn.execute(
                    "UPDATE comments SET artifact_path = ?, updated_at = ? WHERE project_id = ? AND artifact_path = ?",
                    (norm_to, now_mv, proj["id"], norm_from),
                )
                esc_from = norm_from.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "/%"
                cur_cm = await conn.execute(
                    "SELECT id, artifact_path FROM comments WHERE project_id = ? AND artifact_path LIKE ? ESCAPE '\\'",
                    (proj["id"], esc_from),
                )
                prefix = norm_from.rstrip("/") + "/"
                for cm_row in await cur_cm.fetchall():
                    old_p = str(cm_row["artifact_path"])
                    if old_p.startswith(prefix):
                        new_p = norm_to.rstrip("/") + "/" + old_p[len(prefix):]
                        await conn.execute(
                            "UPDATE comments SET artifact_path = ?, updated_at = ? WHERE id = ?",
                            (new_p, now_mv, cm_row["id"]),
                        )
                await cur_cm.close()
                await conn.commit()
                await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
                return await _with_hint(conn, proj["id"], res)

            if clean_action == "delete_scratch":
                if not rel_path:
                    raise ValueError("rel_path is required for action='delete_scratch'.")
                _check_not_workspace_link(rel_path)
                try:
                    check_safe_delete(root, rel_path)
                except PathAccessError as exc:
                    raise PermissionError(str(exc)) from exc
                res = await asyncio.to_thread(
                    delete_project_path, root, rel_path, recursive=recursive, actor_role=role, phase=str(proj.get("current_phase") or "active")
                )
                await mark_deleted_file_comments_stale(conn, project_id=proj["id"], artifact_path=rel_path)
                await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
                return await _with_hint(conn, proj["id"], res)

            if clean_action == "extract_zip":
                if not rel_path:
                    raise ValueError("rel_path is required for action='extract_zip'.")
                _check_not_workspace_link(rel_path)
                if dest_rel_path:
                    _check_not_workspace_link(dest_rel_path)
                    _check_not_raw_data(dest_rel_path)
                res = await asyncio.to_thread(
                    extract_project_zip,
                    root,
                    rel_path,
                    dest_rel_path=dest_rel_path,
                    actor_role=role,
                    phase=str(proj.get("current_phase") or "active"),
                )
                await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
                return await _with_hint(conn, proj["id"], res)

            if clean_action == "revert_agent_commit":
                if not commit_sha:
                    raise ValueError("commit_sha is required for action='revert_agent_commit'.")
                info_c = get_commit_author_info(root, commit_sha.strip())
                if info_c is None:
                    raise ValueError(
                        f"Could not verify commit authorship for {commit_sha!r}; refusing to revert."
                    )
                role_l = str(info_c.get("agent_role") or "").strip().lower()
                author_l = f"{info_c.get('author_name', '')} {info_c.get('author_email', '')}".lower()
                subj_l = str(info_c.get("subject") or "").strip().lower()
                if (
                    not role_l
                    or role_l == "system"
                    or "human" in role_l
                    or "human" in author_l
                    or subj_l.startswith(("human ", "human:"))
                ):
                    raise PermissionError(
                        "HUMAN_COMMIT_PROTECTED: Cannot revert a human/system or untrailered commit via MCP."
                    )
                res = await asyncio.to_thread(revert_git_commit, root, commit_sha)
                await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
                return await _with_hint(conn, proj["id"], res)

        raise ValueError(
            f"Unsupported action {action!r}; expected status, log, diff, mkdir, move, delete_scratch, extract_zip, or revert_agent_commit."
        )

    return sub
