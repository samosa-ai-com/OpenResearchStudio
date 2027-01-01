"""Studio REST API routers: literature, paywall queue, comments, submission, skills, memory, AIR & host."""

from __future__ import annotations

import asyncio
import binascii
import json
import uuid
import zipfile
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

import structlog
from fastapi import APIRouter, File, Form, Query, Request, UploadFile
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from openresearchstudio.api.errors import ApiError, clean_key_error, safe_json_loads
from openresearchstudio.api.routers.secrets import _reload_referencing_servers
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.repositories import SecretMetadataRepository, VaultBackend
from openresearchstudio.engine.activity_tracker import describe_mcp_action, extract_project_ref
from openresearchstudio.http.security import extract_host_parts
from openresearchstudio.legal import get_legal_bundle
from openresearchstudio.mcp_server.studio_provider import get_role_tools_matrix
from openresearchstudio.paths import resolve_skill_catalog_path
from openresearchstudio.studio.air_presets import (
    build_harness_snippets,
    build_preset_details,
    default_air_presets,
)
from openresearchstudio.studio.alerts import (
    VALID_ALERT_KINDS,
    acknowledge_alert,
    compute_comment_alert_fingerprint,
    compute_failed_batch_fingerprint,
    is_simple_alert_acknowledged,
    list_alert_acknowledgements,
    restore_alert,
)
from openresearchstudio.studio.auditors import run_all_auditors
from openresearchstudio.studio.author_voice import (
    add_voice_sample,
    apply_learned_rules,
    compare_draft_to_voice,
    extract_human_edit_diffs,
    extract_text_from_file,
    load_voice_profile,
    public_voice_profile_view,
    remove_voice_sample,
    update_voice_preferences,
)
from openresearchstudio.studio.comments import (
    add_comment,
    delete_comment,
    list_comments,
    reply_to_comment,
    set_comment_status,
    update_comment_body,
)
from openresearchstudio.studio.datasets import (
    copy_local_dataset,
    ingest_uploaded_dataset,
    link_local_dataset,
    list_datasets,
)
from openresearchstudio.studio.domain_inference import infer_project_domains
from openresearchstudio.studio.global_search import global_studio_search
from openresearchstudio.studio.host_resources import get_host_resources
from openresearchstudio.studio.human_requests import (
    create_human_request,
    delete_human_request,
    get_human_request,
    list_human_requests,
    resolve_human_request,
)
from openresearchstudio.studio.journals import (
    delete_custom_journal,
    export_submission_bundle,
    get_project_checklists,
    list_checklists,
    list_domain_packs,
    load_journals,
    match_journals,
    queue_journal_template,
    save_custom_journal,
    update_project_checklist_items,
    upload_journal_template,
)
from openresearchstudio.studio.knowledge_graph import build_project_knowledge_graph
from openresearchstudio.studio.literature import search_multi_source
from openresearchstudio.studio.manuscript_build import (
    compile_latex_to_pdf,
    export_manuscript_docx,
)
from openresearchstudio.studio.mcp_presets import (
    install_all_essential_presets,
    install_mcp_preset,
    list_enriched_presets,
)
from openresearchstudio.studio.memory import (
    _UNSET as _MEMORY_UNSET,
)
from openresearchstudio.studio.memory import (
    memory_forget,
    memory_record,
    memory_search_paginated,
    memory_update,
)
from openresearchstudio.studio.paper_library import (
    PAPER_SORT_SQL,
    PAYWALL_SORT_SQL,
    VALID_PAPER_PDF_STATUSES,
    VALID_PAYWALL_STATUS_FILTERS,
    VALID_PURPOSES,
    count_project_papers,
    fetch_oa_pdf,
    get_next_paywall_batch,
    import_bibtex_or_ris,
    list_paywall_queue,
    list_project_papers,
    queue_paywalled_papers,
    resolve_paywall_upload,
    resolve_paywalled_papers,
    summarize_project_papers,
    sync_project_bibtex,
    upsert_paper_and_link,
)
from openresearchstudio.studio.path_security import PathAccessError, atomic_write_text, slugify
from openresearchstudio.studio.portal_kit import extract_portal_kit
from openresearchstudio.studio.preferences import (
    get_studio_preferences,
    update_studio_preferences,
)
from openresearchstudio.studio.projects import (
    get_project,
    rmtree_force,
    save_uploaded_project_file,
    sync_project_contracts,
    touch_project_updated_at,
)
from openresearchstudio.studio.review_packets import create_review_packet, list_review_packets
from openresearchstudio.studio.skill_librarian import (
    CoreSkillProtectedError,
    bulk_toggle_skills,
    query_skills_catalog,
    reset_skill_overrides,
    set_skill_enabled,
    skills_load,
    sync_skill_catalog,
)
from openresearchstudio.studio.state_machine import (
    GATES,
    compute_project_phase_drift,
)
from openresearchstudio.vault.base import InvalidSecretNameError, validate_secret_name

_logger = structlog.get_logger("openresearchstudio.api.studio_research")
router = APIRouter(prefix="/studio", tags=["studio-research"])


class CommentIn(BaseModel):
    artifact_path: str
    artifact_kind: str
    anchor: dict[str, Any] = {}
    body: str
    severity: str = "note"


class ReplyIn(BaseModel):
    body: str


class CommentStatusIn(BaseModel):
    status: str | None = None
    body: str | None = None
    severity: str | None = None


class ImportBibIn(BaseModel):
    raw_text: str
    purpose: str = "background"


class CompilePdfIn(BaseModel):
    tex_rel_path: str = "manuscript/main.tex"


class ExportDocxIn(BaseModel):
    source_rel_path: str = "manuscript/main.tex"
    bib_rel_path: str | None = None


class CustomJournalIn(BaseModel):
    id: str = ""
    name: str
    publisher: str = ""
    scope: str = ""
    keywords: list[str] = []
    formats: list[str] = ["latex", "docx"]
    abstract_max_words: int = 250
    forbid_em_dash: bool = False
    author_guidelines_url: str = ""


class AuditorWaiverIn(BaseModel):
    auditor_name: str
    finding_hash: str
    rationale: str


class ExportBundleIn(BaseModel):
    include_ai_publication: bool = True
    include_reproducibility_code: bool = False
    force_draft_export: bool = False


class VerifyBundleIn(BaseModel):
    rel_path: str = ""


class LitSearchIn(BaseModel):
    query: str
    limit_per_source: int = Field(default=20, ge=1, le=100)
    sources: list[str] | None = None
    page: int = Field(default=1, ge=1)
    year_from: int | None = None
    year_to: int | None = None
    sort: str = "relevance"


class PaywallQueueIn(BaseModel):
    items: list[dict[str, Any]]


class PaywallItemPatchIn(BaseModel):
    status: Literal["resolved", "skipped", "queued", "opened"]
    note: str = ""


class PaywallResolveIn(BaseModel):
    queue_ids: list[str] | None = None
    dois: list[str] | None = None
    all_open: bool = False
    status: str = "resolved"
    delete: bool = False
    note: str = ""


class SavePaperIn(BaseModel):
    title: str
    authors: list[str] = []
    year: int | None = None
    venue: str = ""
    doi: str | None = None
    pmid: str | None = None
    arxiv_id: str | None = None
    abstract: str = ""
    source_db: str = "openalex"
    oa_pdf_url: str | None = None
    purpose: str = "core-cited"


class PaperPurposePatchIn(BaseModel):
    purpose: str


class ChecklistItemPatchIn(BaseModel):
    checked: bool | None = None
    note: str | None = None


class DomainInferIn(BaseModel):
    name: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=4000)
    include_inactive: bool = False


class JournalMatchIn(BaseModel):
    keywords: list[str]
    preferred_format: str | None = None
    domain_pack: str = "all"


class JournalSelectIn(BaseModel):
    journal_id: str
    reporting_standard: str | None = None


class TemplateQueueIn(BaseModel):
    journal_id: str
    journal_name: str
    official_url: str
    notes: str = ""


class MemoryIn(BaseModel):
    category: str = "lessons_learned"
    title: str
    lesson: str
    scope: str | None = None
    applies_when: str = ""
    tags: list[str] = []
    project_id: str | None = None


class MemoryStatusIn(BaseModel):
    status: str | None = None
    scope: str | None = None
    project_id: str | None = None
    category: str | None = None
    title: str | None = None
    lesson: str | None = None
    applies_when: str | None = None
    tags: list[str] | None = None


class CustomSkillIn(BaseModel):
    name: str
    description: str
    domain: str = "lab"
    phase: str = "any"
    body: str


class SkillPatchIn(BaseModel):
    enabled: bool


class BulkToggleSkillsIn(BaseModel):
    enabled: bool = True
    skill_ids: list[str] | None = None
    domain: str | None = None
    category: str | None = None
    language: str | None = None
    source_repo: str | None = None
    preset: str | None = None


class StudioPreferencesIn(BaseModel):
    active_model_preset: str | None = None
    preset_base_urls: dict[str, str] | None = None
    include_non_english_skills: bool | None = None
    default_domain_pack: str | None = None
    enabled_domain_packs: list[str] | None = None
    fields_onboarding_completed: bool | None = None
    allow_remote_job_exec: bool | None = None
    allowed_data_roots: list[str] | None = None
    projects_layout: str | None = None
    home_dashboard: dict[str, Any] | None = None


class TelemetryConsentIn(BaseModel):
    terms_accepted: bool
    telemetry_enabled: bool
    surface: Literal["first_run", "settings"] = "settings"


class TelemetryInterestIn(BaseModel):
    tier: Literal["zdr", "hipaa_baa", "standard"]


class TelemetrySetupStepIn(BaseModel):
    step: Literal["complete", "connect_agent", "fields", "network", "readiness", "terms"]
    action: Literal["shown", "completed", "skipped"]


class TelemetryUiFeedbackIn(BaseModel):
    surface: Literal[
        "files_viewer",
        "knowledge_graph",
        "literature_map",
        "other",
        "pipeline_gates",
        "projects_home",
        "second_brain",
        "setup_wizard",
        "submission_bundle",
    ]
    sentiment: Literal["up", "down"]
    reason: Literal["bug", "clear", "confusing", "helpful", "missing_feature", "slow"] | None = None


class TelemetryFeedbackIn(BaseModel):
    category: Literal["bug", "feature_request", "other", "praise", "ux"]
    message: str
    surface: str = "global_dialog"
    sentiment: Literal["up", "down", "neutral"] | None = None


# --- Literature & Shared PDF Library ---
@router.post("/literature/search")
async def api_lit_search(body: LitSearchIn, request: Request) -> dict[str, Any]:
    src_tuple = tuple(body.sources) if body.sources else ("openalex", "europe_pmc", "arxiv", "crossref")
    res = await search_multi_source(
        body.query,
        sources=src_tuple,
        limit_per_source=body.limit_per_source,
        page=body.page,
        year_from=body.year_from,
        year_to=body.year_to,
        sort=body.sort,
    )
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "lit_search"})
    return res


@router.post("/projects/{project_ref}/lit-search")
async def api_project_lit_search(project_ref: str, body: LitSearchIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    src_tuple = tuple(body.sources) if body.sources else ("openalex", "europe_pmc", "arxiv", "crossref")
    res = await search_multi_source(
        body.query,
        sources=src_tuple,
        limit_per_source=body.limit_per_source,
        page=body.page,
        year_from=body.year_from,
        year_to=body.year_to,
        sort=body.sort,
    )
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "lit_search"})
    return res


@router.get("/projects/{project_ref}/papers")
async def api_list_papers(
    project_ref: str,
    request: Request,
    purpose: str | None = None,
    q: str = "",
    sort: str = "recent",
    pdf_status: str = "all",
    limit: int = 200,
    offset: int = 0,
    include_summary: bool = False,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    sort_clean = (sort or "recent").strip().lower()
    if sort_clean not in PAPER_SORT_SQL:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid sort: {sort!r}. Must be one of {sorted(PAPER_SORT_SQL)}.",
        )
    pdf_clean = (pdf_status or "all").strip().lower()
    if pdf_clean not in VALID_PAPER_PDF_STATUSES:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid pdf_status: {pdf_status!r}. Must be one of {sorted(VALID_PAPER_PDF_STATUSES)}.",
        )
    bounded_limit = max(1, min(5000, int(limit)))
    bounded_offset = max(0, int(offset))
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    papers = await list_project_papers(
        conn,
        proj["id"],
        purpose=purpose,
        query=q,
        sort=sort_clean,
        pdf_status=pdf_clean,
        limit=bounded_limit,
        offset=bounded_offset,
    )
    total = await count_project_papers(
        conn,
        proj["id"],
        purpose=purpose,
        query=q,
        pdf_status=pdf_clean,
    )
    payload: dict[str, Any] = {
        "papers": papers,
        "total": total,
        "limit": bounded_limit,
        "offset": bounded_offset,
    }
    if include_summary:
        payload["summary"] = await summarize_project_papers(conn, proj["id"])
    return payload


@router.post("/projects/{project_ref}/papers/sync-bib")
async def api_sync_bibtex(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    return await sync_project_bibtex(conn, project_id=proj["id"], project_root=Path(proj["root_path"]))


@router.post("/projects/{project_ref}/papers/import-bib", status_code=201)
async def api_import_bibtex(project_ref: str, body: ImportBibIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await import_bibtex_or_ris(
            conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            raw_text=body.raw_text,
            purpose=body.purpose,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    _publish_studio_changed(request, kind="paper_saved", project_id=proj["id"])
    return res


@router.post("/projects/{project_ref}/papers/{paper_id}/fetch-pdf")
async def api_fetch_oa_pdf(project_ref: str, paper_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await fetch_oa_pdf(
            conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            paper_id=paper_id,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "FETCH_ERROR", str(exc))
    except Exception as exc:
        _logger.warning("oa_pdf_download_failed", paper_id=paper_id, error=str(exc))
        raise ApiError(
            502,
            "UPSTREAM_FETCH_ERROR",
            "Could not download the open-access PDF from the upstream source. You can upload the PDF manually instead.",
        )
    _publish_studio_changed(request, kind="paper_updated", project_id=proj["id"])
    return res


@router.post("/projects/{project_ref}/papers", status_code=201)
async def api_save_paper(project_ref: str, body: SavePaperIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        saved = await upsert_paper_and_link(
            conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            title=body.title,
            authors=body.authors,
            year=body.year,
            venue=body.venue,
            doi=body.doi,
            pmid=body.pmid,
            arxiv_id=body.arxiv_id,
            abstract=body.abstract,
            source_db=body.source_db,
            oa_pdf_url=body.oa_pdf_url,
            purpose=body.purpose,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    _publish_studio_changed(request, kind="paper_saved", project_id=proj["id"])
    return {"paper": saved}


@router.patch("/projects/{project_ref}/papers/{paper_id}")
async def api_patch_paper_purpose(
    project_ref: str,
    paper_id: str,
    body: PaperPurposePatchIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    if body.purpose not in VALID_PURPOSES:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid purpose: {body.purpose!r}. Must be one of {sorted(VALID_PURPOSES)}.",
        )
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "UPDATE project_papers SET purpose = ? WHERE project_id = ? AND paper_id = ?",
        (body.purpose, proj["id"], paper_id),
    )
    if cur.rowcount > 0:
        await touch_project_updated_at(conn, proj["id"], commit=False)
    await conn.commit()
    if cur.rowcount == 0:
        raise ApiError(404, "NOT_FOUND", f"Paper link not found: {paper_id!r}")
    _publish_studio_changed(request, kind="paper_updated", project_id=proj["id"])
    return {"paper_id": paper_id, "purpose": body.purpose}


@router.delete("/projects/{project_ref}/papers/{paper_id}")
async def api_unlink_paper(project_ref: str, paper_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "DELETE FROM project_papers WHERE project_id = ? AND paper_id = ?",
        (proj["id"], paper_id),
    )
    if cur.rowcount > 0:
        await touch_project_updated_at(conn, proj["id"], commit=False)
    await conn.commit()
    if cur.rowcount == 0:
        raise ApiError(404, "NOT_FOUND", f"Paper link not found: {paper_id!r}")
    _publish_studio_changed(request, kind="paper_updated", project_id=proj["id"])
    return {"deleted": True, "paper_id": paper_id}


@router.get("/projects/{project_ref}/paywall-queue")
async def api_get_paywall_queue(
    project_ref: str,
    request: Request,
    q: str = "",
    status: str = "all",
    sort: str = "priority_asc",
    limit: int | None = None,
    offset: int = 0,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    status_clean = (status or "all").strip().lower()
    if status_clean not in VALID_PAYWALL_STATUS_FILTERS:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid status filter: {status!r}. Must be one of {sorted(VALID_PAYWALL_STATUS_FILTERS)}.",
        )
    sort_clean = (sort or "priority_asc").strip().lower()
    if sort_clean not in PAYWALL_SORT_SQL:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid sort: {sort!r}. Must be one of {sorted(PAYWALL_SORT_SQL)}.",
        )
    bounded_limit = max(1, min(5000, int(limit))) if limit is not None else None
    bounded_offset = max(0, int(offset))
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    res = await list_paywall_queue(
        conn,
        proj["id"],
        query=q,
        status=status_clean,
        sort=sort_clean,
        limit=bounded_limit,
        offset=bounded_offset,
    )
    return {
        **res,
        "limit": bounded_limit,
        "offset": bounded_offset,
    }


@router.post("/projects/{project_ref}/paywall-queue", status_code=201)
async def api_add_paywall(project_ref: str, body: PaywallQueueIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    queued = await queue_paywalled_papers(conn, project_id=proj["id"], items=body.items)
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="paywall_updated", project_id=proj["id"])
    return {"queued": queued}


@router.post("/projects/{project_ref}/paywall-queue/next-batch")
async def api_next_paywall_batch(project_ref: str, request: Request, batch_size: int = 10) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    batch = await get_next_paywall_batch(conn, project_id=proj["id"], batch_size=batch_size, mark_opened=True)
    if batch:
        _publish_studio_changed(request, kind="paywall_updated", project_id=proj["id"])
    return {"batch": batch}


@router.post("/projects/{project_ref}/paywall-queue/resolve")
async def api_resolve_paywall_queue(
    project_ref: str,
    body: PaywallResolveIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await resolve_paywalled_papers(
            conn,
            project_id=proj["id"],
            queue_ids=body.queue_ids,
            dois=body.dois,
            all_open=body.all_open,
            status=body.status,
            delete=body.delete,
            note=body.note,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="paywall_updated", project_id=proj["id"])
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "paywall_resolve"})
    return res


@router.patch("/projects/{project_ref}/paywall-queue/{queue_id}")
async def api_patch_paywall_item(
    project_ref: str,
    queue_id: str,
    body: PaywallItemPatchIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await resolve_paywalled_papers(
            conn,
            project_id=proj["id"],
            queue_ids=[queue_id],
            status=body.status,
            note=body.note,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    if res["updated_count"] == 0:
        raise ApiError(404, "NOT_FOUND", f"Paywall queue item not found: {queue_id!r}")
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="paywall_updated", project_id=proj["id"])
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "paywall_resolve"})
    return res


@router.delete("/projects/{project_ref}/paywall-queue/{queue_id}")
async def api_delete_paywall_item(
    project_ref: str,
    queue_id: str,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "DELETE FROM paywall_queue WHERE project_id = ? AND id = ?",
        (proj["id"], queue_id),
    )
    if cur.rowcount > 0:
        await touch_project_updated_at(conn, proj["id"], commit=False)
    await conn.commit()
    if cur.rowcount == 0:
        raise ApiError(404, "NOT_FOUND", f"Paywall queue item not found: {queue_id!r}")
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="paywall_deleted", project_id=proj["id"])
    return {"deleted": True, "queue_id": queue_id}


@router.post("/projects/{project_ref}/paywall-queue/upload")
async def api_upload_paywall_pdf(
    project_ref: str,
    request: Request,
    file: UploadFile = File(...),
    queue_id: str = Form(""),
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    raw = await file.read()
    try:
        res = await resolve_paywall_upload(
            conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            queue_id=queue_id or None,
            filename=file.filename or "paper.pdf",
            pdf_bytes=raw,
        )
    except (PathAccessError, PermissionError):
        raise ApiError(403, "PATH_DENIED", "Cannot store the uploaded PDF at the requested path.")
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not save the uploaded PDF to disk.")
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="paywall_updated", project_id=proj["id"])
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "paywall_resolve"})
    return res


# --- Universal Anchored Comments ---
@router.get("/projects/{project_ref}/comments")
async def api_list_comments(
    project_ref: str,
    request: Request,
    status: str | None = None,
    artifact_path: str | None = None,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    items = await list_comments(
        conn,
        project_id=proj["id"],
        project_root=Path(proj["root_path"]),
        status=status,
        artifact_path=artifact_path,
    )
    return {"comments": items}


@router.post("/projects/{project_ref}/comments", status_code=201)
async def api_add_comment(project_ref: str, body: CommentIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    try:
        cmt = await add_comment(
            conn,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            artifact_path=body.artifact_path,
            artifact_kind=body.artifact_kind,
            anchor=body.anchor,
            body=body.body,
            author_role="human",
            severity=body.severity,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="comment_updated", project_id=proj["id"])
    return {"comment": cmt}


@router.post("/comments/{comment_id}/reply", status_code=201)
async def api_reply_comment(comment_id: str, body: ReplyIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        reply = await reply_to_comment(conn, comment_id=comment_id, body=body.body, author_role="human")
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    project_id = reply.get("project_id")
    if project_id:
        await sync_project_contracts(conn, project_id=project_id, data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(
        request,
        kind="comment_updated",
        project_id=project_id,
        detail={"comment_id": comment_id},
    )
    return {"reply": reply}


@router.patch("/comments/{comment_id}")
async def api_patch_comment(comment_id: str, body: CommentStatusIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        res: dict[str, Any] = {"id": comment_id}
        if body.body is not None:
            res.update(await update_comment_body(conn, comment_id=comment_id, body=body.body, severity=body.severity))
        if body.status is not None:
            res.update(await set_comment_status(conn, comment_id=comment_id, status=body.status))
        project_id = res.get("project_id")
        if project_id:
            await sync_project_contracts(conn, project_id=project_id, data_dir=request.app.state.studio_ctx.data_dir)
        _publish_studio_changed(
            request,
            kind="comment_updated",
            project_id=project_id,
            detail={"comment_id": comment_id},
        )
        return res
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.delete("/comments/{comment_id}")
async def api_delete_comment(comment_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        res = await delete_comment(conn, comment_id=comment_id)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    project_id = res.get("project_id")
    if project_id:
        await sync_project_contracts(conn, project_id=project_id, data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(
        request,
        kind="comment_deleted",
        project_id=project_id,
        detail={"comment_id": comment_id},
    )
    return res


# --- Journals, Checklists, Templates, Manuscript Build, Auditors, AI Twin, Review Packets, Bundle ---
@router.get("/domain-packs")
async def api_list_domain_packs(request: Request, only_enabled: bool = False) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    prefs = await get_studio_preferences(request.app.state.db_conn)
    enabled = list(prefs.get("enabled_domain_packs") or [])
    packs = list_domain_packs(ctx.domain_packs_dir, enabled_packs=enabled)
    if only_enabled:
        packs = [p for p in packs if p["enabled"]]
    return {
        "domain_packs": packs,
        "enabled_domain_packs": enabled,
        "fields_onboarding_completed": bool(prefs.get("fields_onboarding_completed", False)),
    }


@router.post("/domain-packs/infer")
async def api_infer_domain_packs(body: DomainInferIn, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    prefs = await get_studio_preferences(request.app.state.db_conn)
    fallback = str(prefs.get("default_domain_pack") or "biomedical-engineering")
    enabled = list(prefs.get("enabled_domain_packs") or [])
    allowed = None if body.include_inactive else (enabled if enabled else None)
    return infer_project_domains(
        body.name,
        body.description,
        domain_packs_dir=ctx.domain_packs_dir,
        fallback_pack=fallback,
        allowed_packs=allowed,
    )


@router.get("/journals")
async def api_list_journals(
    request: Request,
    domain_pack: str = "all",
    only_enabled: bool = False,
) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    dp = ctx.domain_packs_dir
    effective_dp = domain_pack
    if only_enabled and domain_pack.strip().lower() in {"", "all", "*"}:
        prefs = await get_studio_preferences(request.app.state.db_conn)
        enabled = list(prefs.get("enabled_domain_packs") or [])
        if enabled:
            effective_dp = ",".join(enabled)
    return {
        "domain_pack": effective_dp,
        "journals": load_journals(dp, domain_pack=effective_dp, custom_journals_dir=ctx.data_dir / "custom_journals"),
        "checklists": list_checklists(dp, domain_pack=effective_dp),
    }


@router.post("/journals", status_code=201)
async def api_create_custom_journal(body: CustomJournalIn, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    try:
        j = save_custom_journal(ctx.data_dir / "custom_journals", body.model_dump())
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    return {"journal": j}


@router.delete("/journals/{journal_id}")
async def api_delete_custom_journal(journal_id: str, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    if not delete_custom_journal(ctx.data_dir / "custom_journals", journal_id):
        raise ApiError(404, "NOT_FOUND", f"Custom journal not found: {journal_id!r}")
    return {"deleted": journal_id}


@router.post("/journals/match")
async def api_match_journals(body: JournalMatchIn, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    journals = load_journals(
        ctx.domain_packs_dir,
        domain_pack=body.domain_pack,
        custom_journals_dir=ctx.data_dir / "custom_journals",
    )
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "journal_match"})
    return {"matches": match_journals(journals, keywords=body.keywords, preferred_format=body.preferred_format)}


@router.post("/projects/{project_ref}/journal")
async def api_select_journal(project_ref: str, body: JournalSelectIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    now_iso = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    await conn.execute(
        "UPDATE projects SET target_journal_id = ?, reporting_standard = ?, updated_at = ? WHERE id = ?",
        (body.journal_id, body.reporting_standard, now_iso, proj["id"]),
    )
    await conn.commit()
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="journal_selected", project_id=proj["id"])
    return {"ok": True, "journal_id": body.journal_id, "reporting_standard": body.reporting_standard}


@router.get("/projects/{project_ref}/templates")
async def api_list_templates(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute("SELECT * FROM template_queue WHERE project_id = ? ORDER BY created_at DESC", (proj["id"],))
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    return {"templates": rows}


@router.post("/projects/{project_ref}/templates", status_code=201)
async def api_queue_template(project_ref: str, body: TemplateQueueIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    tpl = await queue_journal_template(
        conn,
        project_id=proj["id"],
        journal_id=body.journal_id,
        journal_name=body.journal_name,
        official_url=body.official_url,
        notes=body.notes,
    )
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="template_updated", project_id=proj["id"])
    return {"template": tpl}


@router.post("/projects/{project_ref}/templates/{template_id}/upload")
async def api_upload_template(project_ref: str, template_id: str, request: Request, file: UploadFile = File(...)) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        data = await file.read()
        res = await upload_journal_template(
            conn,
            project_root=Path(proj["root_path"]),
            template_id=template_id,
            filename=file.filename or "template.zip",
            data=data,
            project_id=proj["id"],
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except (PathAccessError, PermissionError):
        raise ApiError(403, "PATH_DENIED", "Permission denied while saving the template file.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not save the uploaded template file.")
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="template_uploaded", project_id=proj["id"], detail={"template_id": template_id})
    return res


@router.delete("/projects/{project_ref}/templates/{template_id}")
async def api_delete_template(project_ref: str, template_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "DELETE FROM template_queue WHERE project_id = ? AND id = ?",
        (proj["id"], template_id),
    )
    await conn.commit()
    if cur.rowcount == 0:
        raise ApiError(404, "NOT_FOUND", f"Template queue entry not found: {template_id!r}")
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="template_deleted", project_id=proj["id"], detail={"template_id": template_id})
    return {"deleted": template_id}


@router.post("/projects/{project_ref}/manuscript/compile-pdf")
async def api_compile_manuscript_pdf(project_ref: str, body: CompilePdfIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await asyncio.to_thread(
            compile_latex_to_pdf,
            Path(proj["root_path"]),
            tex_rel_path=body.tex_rel_path,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except (PermissionError, PathAccessError) as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except RuntimeError as exc:
        raise ApiError(400, "COMPILER_UNAVAILABLE", str(exc))
    return res


@router.post("/projects/{project_ref}/manuscript/export-docx")
async def api_export_manuscript_docx(project_ref: str, body: ExportDocxIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await asyncio.to_thread(
            export_manuscript_docx,
            Path(proj["root_path"]),
            source_rel_path=body.source_rel_path,
            bib_rel_path=body.bib_rel_path,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except (PermissionError, PathAccessError) as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except RuntimeError as exc:
        raise ApiError(400, "PANDOC_UNAVAILABLE", str(exc))
    return res


@router.post("/projects/{project_ref}/auditors/run")
async def api_run_auditors(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    aud = await run_all_auditors(
        conn,
        project=proj,
        data_dir=ctx.data_dir,
        domain_packs_dir=ctx.domain_packs_dir,
    )
    ors_dir = Path(proj["root_path"]) / ".ors"
    ors_dir.mkdir(parents=True, exist_ok=True)
    atomic_write_text(ors_dir / "last_audit.json", json.dumps(aud, indent=2, default=str))
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "auditor_run"})
    return {"all_passed": all(v.get("passed", False) for v in aud.values()), "auditors": aud}


@router.get("/projects/{project_ref}/auditors/last")
async def api_get_last_audit(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    root = Path(proj["root_path"]).resolve()
    last_path = root / ".ors" / "last_audit.json"
    if last_path.is_symlink() or not last_path.is_file() or not last_path.resolve().is_relative_to(root):
        return {"has_audit": False, "ran_at": None, "all_passed": False, "auditors": {}}
    try:
        raw_text = await asyncio.to_thread(last_path.read_text, encoding="utf-8")
        aud = json.loads(raw_text)
        if not isinstance(aud, dict):
            return {"has_audit": False, "ran_at": None, "all_passed": False, "auditors": {}}
        dict_vals = [v for v in aud.values() if isinstance(v, dict)]
        if not dict_vals:
            return {"has_audit": False, "ran_at": None, "all_passed": False, "auditors": {}}
        ran_at = (
            datetime.fromtimestamp(last_path.stat().st_mtime, tz=UTC)
            .isoformat(timespec="seconds")
            .replace("+00:00", "Z")
        )
        all_passed = all(v.get("passed", False) for v in dict_vals)
        return {"has_audit": True, "ran_at": ran_at, "all_passed": all_passed, "auditors": aud}
    except Exception:
        return {"has_audit": False, "ran_at": None, "all_passed": False, "auditors": {}}


@router.get("/projects/{project_ref}/submission/portal-kit")
async def api_get_submission_portal_kit(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    return await asyncio.to_thread(
        extract_portal_kit,
        proj,
        domain_packs_dir=ctx.domain_packs_dir,
        data_dir=ctx.data_dir,
    )


@router.get("/projects/{project_ref}/auditors/waivers")
async def api_list_auditor_waivers(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "SELECT * FROM auditor_waivers WHERE project_id = ? ORDER BY created_at DESC",
        (proj["id"],),
    )
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    return {"waivers": rows}


@router.post("/projects/{project_ref}/auditors/waivers", status_code=201)
async def api_create_auditor_waiver(project_ref: str, body: AuditorWaiverIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    rationale = body.rationale.strip()
    if not rationale:
        raise ApiError(400, "VALIDATION_ERROR", "A brief rationale is required to waive an auditor finding.")
    wid = str(uuid.uuid4())
    now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    await conn.execute(
        """
        INSERT INTO auditor_waivers (id, project_id, auditor_name, finding_hash, rationale, waived_by, created_at)
        VALUES (?, ?, ?, ?, ?, 'human', ?)
        ON CONFLICT(project_id, auditor_name, finding_hash) DO UPDATE SET
            rationale = excluded.rationale,
            created_at = excluded.created_at
        """,
        (wid, proj["id"], body.auditor_name.strip(), body.finding_hash.strip(), rationale[:500], now),
    )
    await conn.commit()
    return {"id": wid, "auditor_name": body.auditor_name, "finding_hash": body.finding_hash, "rationale": rationale}


@router.delete("/projects/{project_ref}/auditors/waivers/{waiver_id}")
async def api_delete_auditor_waiver(project_ref: str, waiver_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "DELETE FROM auditor_waivers WHERE project_id = ? AND id = ?",
        (proj["id"], waiver_id),
    )
    await conn.commit()
    if cur.rowcount == 0:
        raise ApiError(404, "NOT_FOUND", f"Waiver not found: {waiver_id!r}")
    return {"deleted": waiver_id}


@router.get("/projects/{project_ref}/reviews")
async def api_list_reviews(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    return {"packets": await list_review_packets(conn, proj["id"])}


@router.get("/projects/{project_ref}/checklists")
async def api_get_project_checklists(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    return await get_project_checklists(
        conn,
        project=proj,
        domain_packs_dir=request.app.state.studio_ctx.domain_packs_dir,
    )


@router.patch("/projects/{project_ref}/checklists/{checklist_id}/{item_id}")
async def api_patch_checklist_item(
    project_ref: str,
    checklist_id: str,
    item_id: str,
    body: ChecklistItemPatchIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    upd: dict[str, Any] = {
        "checklist_id": checklist_id,
        "item_id": item_id,
    }
    if body.checked is not None:
        upd["checked"] = body.checked
    if body.note is not None:
        upd["note"] = body.note
    try:
        applied = await update_project_checklist_items(conn, project_id=proj["id"], updates=[upd])
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    if not applied:
        raise ApiError(404, "NOT_FOUND", "Checklist item not found.")
    await touch_project_updated_at(conn, proj["id"], commit=True)
    return {"ok": True, **applied[0]}


@router.post("/projects/{project_ref}/reviews", status_code=201)
async def api_create_review_packet(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    base_url = str(request.app.state.studio_ctx.base_url).rstrip("/")
    pkt = await create_review_packet(
        conn,
        project_id=proj["id"],
        project_slug=proj["slug"],
        mcp_url=f"{base_url}/p/local/reviewer/mcp",
        domain_pack=str(proj.get("domain_pack") or "biomedical-engineering"),
    )
    return {"packet": pkt}


@router.get("/projects/{project_ref}/submission/bundles")
async def api_list_submission_bundles(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    sub_dir = Path(proj["root_path"]) / "submission"
    bundles: list[dict[str, Any]] = []
    if sub_dir.exists():
        zips = sorted(
            (p for p in sub_dir.iterdir() if p.is_file() and p.suffix.lower() == ".zip"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for p in zips:
            st = p.stat()
            rel = f"submission/{p.name}"
            bundles.append(
                {
                    "filename": p.name,
                    "rel_path": rel,
                    "size_bytes": st.st_size,
                    "modified_at": datetime.fromtimestamp(st.st_mtime, tz=UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
                    "download_url": f"/api/v1/studio/projects/{proj['slug']}/file-raw?path={quote(rel, safe='')}&download=1",
                }
            )
    return {"bundles": bundles}


@router.post("/projects/{project_ref}/export-bundle")
async def api_export_bundle(project_ref: str, request: Request, body: ExportBundleIn | None = None) -> dict[str, Any]:
    from openresearchstudio.studio.datasets import list_datasets
    from openresearchstudio.studio.state_machine import check_gate_for_stage, get_gates

    conn = request.app.state.db_conn
    ctx = request.app.state.studio_ctx
    opts = body or ExportBundleIn()
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    draft_unapproved = False
    if not opts.force_draft_export:
        block = await check_gate_for_stage(
            conn,
            project_id=proj["id"],
            project_slug=proj["slug"],
            target_stage="submission_bundle",
            base_url=str(ctx.base_url),
            current_phase=str(proj.get("current_phase") or "init"),
            rigor_mode=str(proj.get("rigor_mode") or "standard"),
        )
        if block is not None:
            raise ApiError(403, "GATE_REQUIRED", block["message"], details=block)
    else:
        draft_unapproved = True

    aud = await run_all_auditors(
        conn,
        project=proj,
        data_dir=ctx.data_dir,
        domain_packs_dir=ctx.domain_packs_dir,
        scan_for_export=True,
        include_reproducibility_code=opts.include_reproducibility_code,
    )
    # Tier-1 hard block: unreviewed/confirmed high-severity PHI or secrets, or unwaived retracted citations
    phi_high = [f for f in (aud.get("phi_scanner") or {}).get("findings") or [] if f.get("severity") == "high"]
    if phi_high:
        raise ApiError(
            403,
            "PHI_EXPORT_BLOCKED",
            f"Export blocked: {len(phi_high)} high-severity PHI/secret finding(s) detected across export directories.",
            details={"findings": phi_high[:20]},
        )
    retracted_hits = [
        f
        for f in (aud.get("citation_verifier") or {}).get("findings") or []
        if f.get("kind") == "retracted_reference"
    ]
    if retracted_hits:
        raise ApiError(
            403,
            "RETRACTED_CITATION_BLOCKED",
            f"Export blocked: {len(retracted_hits)} unwaived retracted citation(s) referenced in manuscript.",
            details={"findings": retracted_hits[:20]},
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

    res = await asyncio.to_thread(
        export_submission_bundle,
        project=proj,
        auditor_results=aud,
        db_snapshot={"datasets": datasets, "papers": papers, "gates": gates, "runs": runs, "figures": figs, "revisions": revs},
        data_dir=ctx.data_dir,
        include_ai_publication=opts.include_ai_publication,
        include_reproducibility_code=opts.include_reproducibility_code,
        draft_unapproved=draft_unapproved,
    )
    res["download_url"] = f"/api/v1/studio/projects/{proj['slug']}/file-raw?path={quote(res['rel_path'], safe='')}&download=1"
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "dual_pub_export"})
    return res


@router.get("/projects/{project_ref}/ai-twin")
async def api_get_ai_twin(project_ref: str, request: Request) -> dict[str, Any]:
    from openresearchstudio.studio.dual_pub import ReleaseSigningService, compile_live_ors

    conn = request.app.state.db_conn
    ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    compiled = await compile_live_ors(conn, proj, data_dir=ctx.data_dir)
    signer = ReleaseSigningService.from_data_dir(ctx.data_dir)
    return {**compiled, "signing_key_fingerprint": signer.key_fingerprint}


@router.post("/projects/{project_ref}/ai-twin/rebuild")
async def api_rebuild_ai_twin(project_ref: str, request: Request) -> dict[str, Any]:
    from openresearchstudio.studio.dual_pub import ReleaseSigningService, compile_live_ors

    conn = request.app.state.db_conn
    ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=ctx.data_dir)
    compiled = await compile_live_ors(conn, proj, data_dir=ctx.data_dir)
    signer = ReleaseSigningService.from_data_dir(ctx.data_dir)
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "dual_pub_export"})
    return {**compiled, "signing_key_fingerprint": signer.key_fingerprint}


@router.post("/projects/{project_ref}/ai-twin/verify-bundle")
async def api_verify_ai_bundle(project_ref: str, body: VerifyBundleIn, request: Request) -> dict[str, Any]:
    from openresearchstudio.studio.dual_pub import verify_release_bundle
    from openresearchstudio.studio.path_security import resolve_within_root

    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    root = Path(proj["root_path"])
    if body.rel_path.strip():
        try:
            target = resolve_within_root(root, body.rel_path.strip())
        except PathAccessError as exc:
            raise ApiError(403, "PATH_DENIED", str(exc))
    else:
        sub = root / "submission"
        zips = sorted(sub.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True) if sub.exists() else []
        if not zips:
            raise ApiError(404, "NOT_FOUND", "No submission bundle ZIP found yet.")
        target = zips[0]
    try:
        res = await asyncio.to_thread(verify_release_bundle, target)
    except (zipfile.BadZipFile, binascii.Error, UnicodeDecodeError, ValueError):
        raise ApiError(400, "INVALID_BUNDLE", "The uploaded bundle is not a valid release ZIP archive.")
    except FileNotFoundError:
        raise ApiError(404, "NOT_FOUND", "Release bundle file not found.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not read the release bundle archive.")
    return {"bundle": target.name, **res}


@router.get("/projects/{project_ref}/provenance")
async def api_list_provenance(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "SELECT id, project_id, trigger, root_hash, git_commit_sha, file_count, dir_count, bytes_hashed, note, created_at FROM provenance_snapshots WHERE project_id = ? ORDER BY created_at DESC",
        (proj["id"],),
    )
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    return {"snapshots": rows}


# --- Skills, Custom Lab Overlays, Memory, Preferences, AIR Presets & Host Resources ---
@router.get("/skills")
async def api_search_skills(
    request: Request,
    query: str = "",
    domain: str | None = None,
    phase: str | None = None,
    category: str | None = None,
    source_repo: str | None = None,
    language: str | None = None,
    enabled_filter: str = "all",
    audit_status: str | None = None,
    include_quarantined: bool = False,
    sort: str = "precedence",
    limit: int = 36,
    offset: int = 0,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        return await query_skills_catalog(
            conn,
            query=query,
            domain=domain,
            phase=phase,
            category=category,
            source_repo=source_repo,
            language=language,
            enabled_filter=enabled_filter,
            audit_status=audit_status,
            include_quarantined=include_quarantined,
            sort=sort,
            limit=limit,
            offset=offset,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


# IMPORTANT: Define static sub-routes (/skills/custom, /skills/bulk-toggle, /skills/reset-overrides)
# BEFORE catch-all /skills/{skill_id:path}.
@router.post("/skills/custom", status_code=201)
async def api_create_custom_skill(body: CustomSkillIn, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    sk_slug = slugify(body.name, fallback="custom-skill")
    sk_dir = ctx.data_dir / "custom_skills" / sk_slug
    sk_file = sk_dir / "SKILL.md"
    content = (
        f"---\nname: {body.name}\ndescription: {body.description}\n"
        f"domain: {body.domain}\nphase: {body.phase}\n---\n\n{body.body}\n"
    )
    atomic_write_text(sk_file, content)
    stats = await sync_skill_catalog(
        request.app.state.db_conn,
        catalog_path=resolve_skill_catalog_path(),
        custom_skills_dir=ctx.data_dir / "custom_skills",
    )
    return {"ok": True, "skill_id": f"lab:{sk_slug}", "path": str(sk_file), "sync_stats": stats}


@router.put("/skills/custom/{skill_id:path}")
async def api_update_custom_skill(skill_id: str, body: CustomSkillIn, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    sk_slug = skill_id.removeprefix("lab:").strip("/")
    sk_file = (ctx.data_dir / "custom_skills" / sk_slug / "SKILL.md").resolve()
    base = (ctx.data_dir / "custom_skills").resolve()
    if not sk_file.is_relative_to(base):
        raise ApiError(403, "FORBIDDEN", "Invalid custom skill path.")
    if not sk_file.exists():
        raise ApiError(404, "NOT_FOUND", f"Custom skill not found: {skill_id!r}")
    content = (
        f"---\nname: {body.name}\ndescription: {body.description}\n"
        f"domain: {body.domain}\nphase: {body.phase}\n---\n\n{body.body}\n"
    )
    atomic_write_text(sk_file, content)
    stats = await sync_skill_catalog(
        request.app.state.db_conn,
        catalog_path=resolve_skill_catalog_path(),
        custom_skills_dir=ctx.data_dir / "custom_skills",
    )
    return {"ok": True, "skill_id": f"lab:{sk_slug}", "sync_stats": stats}


@router.delete("/skills/custom/{skill_id:path}")
async def api_delete_custom_skill(skill_id: str, request: Request) -> dict[str, Any]:
    ctx = request.app.state.studio_ctx
    sk_slug = skill_id.removeprefix("lab:").strip("/")
    sk_dir = (ctx.data_dir / "custom_skills" / sk_slug).resolve()
    base = (ctx.data_dir / "custom_skills").resolve()
    if not sk_dir.is_relative_to(base) or sk_dir == base:
        raise ApiError(403, "FORBIDDEN", "Invalid custom skill path.")
    if not sk_dir.exists():
        raise ApiError(404, "NOT_FOUND", f"Custom skill not found: {skill_id!r}")
    rmtree_force(sk_dir)
    await request.app.state.db_conn.execute(
        "DELETE FROM skill_preferences WHERE skill_id = ?",
        (f"lab:{sk_slug}",),
    )
    await request.app.state.db_conn.commit()
    stats = await sync_skill_catalog(
        request.app.state.db_conn,
        catalog_path=resolve_skill_catalog_path(),
        custom_skills_dir=ctx.data_dir / "custom_skills",
    )
    return {"deleted": f"lab:{sk_slug}", "sync_stats": stats}


@router.post("/skills/reset-overrides")
async def api_reset_skill_overrides(request: Request) -> dict[str, Any]:
    res = await reset_skill_overrides(request.app.state.db_conn)
    _publish_studio_changed(request, kind="skills_updated", detail={"action": "reset_overrides"})
    return res


@router.post("/skills/bulk-toggle")
async def api_bulk_toggle_skills(body: BulkToggleSkillsIn, request: Request) -> dict[str, Any]:
    try:
        res = await bulk_toggle_skills(
            request.app.state.db_conn,
            enabled=body.enabled,
            skill_ids=body.skill_ids,
            domain=body.domain,
            category=body.category,
            language=body.language,
            source_repo=body.source_repo,
            preset=body.preset,
        )
        _publish_studio_changed(request, kind="skills_updated", detail={"preset": body.preset})
        return res
    except CoreSkillProtectedError as exc:
        raise ApiError(400, "CORE_SKILL_PROTECTED", str(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.patch("/skills/{skill_id:path}")
async def api_patch_skill(skill_id: str, body: SkillPatchIn, request: Request) -> dict[str, Any]:
    try:
        res = await set_skill_enabled(request.app.state.db_conn, skill_id, body.enabled)
        _publish_studio_changed(request, kind="skills_updated", detail={"skill_id": skill_id})
        return res
    except CoreSkillProtectedError as exc:
        raise ApiError(400, "CORE_SKILL_PROTECTED", str(exc))
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))


@router.get("/skills/{skill_id:path}")
async def api_load_skill(skill_id: str, request: Request, max_chars: int = 12000) -> dict[str, Any]:
    try:
        return await skills_load(
            request.app.state.db_conn,
            skill_id=skill_id,
            allowed_roots=request.app.state.studio_ctx.skill_allowed_roots(),
            max_chars=max_chars,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc) or "Skill file not found.")
    except PermissionError as exc:
        raise ApiError(403, "FORBIDDEN", str(exc))


@router.get("/memory")
async def api_list_memory(
    request: Request,
    query: str = "",
    scope: str = "all",
    category: str | None = None,
    status: str | None = None,
    author: str | None = None,
    sort: str = "newest",
    include_proposed: bool = True,
    project_id: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        pid = (await get_project(conn, project_id))["id"] if project_id else None
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    try:
        return await memory_search_paginated(
            conn,
            query=query,
            scope=scope,
            project_id=pid,
            category=category,
            status=status,
            author=author,
            sort=sort,
            include_proposed=include_proposed,
            limit=limit,
            offset=offset,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.post("/memory", status_code=201)
async def api_create_memory(body: MemoryIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        if body.scope is not None:
            eff_scope = body.scope.strip().lower()
            if not eff_scope:
                raise ValueError("Invalid memory scope: ''. Expected 'project' or 'lab'.")
        else:
            eff_scope = "project" if body.project_id else "lab"
        pid = (await get_project(conn, body.project_id))["id"] if (body.project_id and eff_scope == "project") else None
        entry = await memory_record(
            conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            category=body.category,
            title=body.title,
            lesson=body.lesson,
            scope=eff_scope,
            applies_when=body.applies_when,
            tags=body.tags,
            project_id=pid,
            created_by="human",
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except PermissionError as exc:
        raise ApiError(403, "PHI_FIREWALL_BLOCKED", str(exc))
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "second_brain_write"})
    return {"entry": entry}


@router.patch("/memory/{entry_id}")
async def api_patch_memory(entry_id: str, body: MemoryStatusIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        has_pid = "project_id" in body.model_fields_set
        resolved_pid: Any = _MEMORY_UNSET
        if has_pid:
            if body.project_id is None:
                resolved_pid = None
            elif not body.project_id.strip():
                raise ValueError("Invalid project_id: must be a project ID/slug or null.")
            else:
                resolved_pid = (await get_project(conn, body.project_id))["id"]
        updated = await memory_update(
            conn,
            entry_id,
            data_dir=request.app.state.studio_ctx.data_dir,
            status=body.status,
            scope=body.scope,
            project_id=resolved_pid,
            category=body.category,
            title=body.title,
            lesson=body.lesson,
            applies_when=body.applies_when,
            tags=body.tags,
            actor="human",
        )
        return {
            "entry": updated,
            "id": updated["id"],
            "status": updated["status"],
            "updated_at": updated["updated_at"],
        }
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except PermissionError as exc:
        raise ApiError(403, "PHI_FIREWALL_BLOCKED", str(exc))


@router.delete("/memory/{entry_id}")
async def api_delete_memory(entry_id: str, request: Request) -> dict[str, Any]:
    return {
        "deleted": await memory_forget(
            request.app.state.db_conn,
            entry_id,
            data_dir=request.app.state.studio_ctx.data_dir,
        )
    }


@router.get("/search")
async def api_global_studio_search(
    request: Request,
    q: str = Query(default="", max_length=200),
    project_slug: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=8, ge=1, le=20),
) -> dict[str, Any]:
    return await global_studio_search(
        request.app.state.db_conn,
        q,
        active_project_slug=project_slug,
        limit_per_group=limit,
    )


@router.get("/projects/{project_ref}/graph")
async def api_get_project_knowledge_graph(
    project_ref: str,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    return await build_project_knowledge_graph(conn, proj)


@router.get("/preferences")
async def api_get_preferences(request: Request) -> dict[str, Any]:
    return {"preferences": await get_studio_preferences(request.app.state.db_conn)}


@router.put("/preferences")
async def api_update_preferences(body: StudioPreferencesIn, request: Request) -> dict[str, Any]:
    updates = body.model_dump(exclude_none=True)
    try:
        prefs = await update_studio_preferences(request.app.state.db_conn, updates)
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            if "active_model_preset" in updates:
                preset_val = "local_ollama" if prefs["active_model_preset"] == "local-ollama" else "byok"
                await tel.record_event("setting_changed", {"key": "model_preset", "value": preset_val})
            if "enabled_domain_packs" in updates:
                await tel.record_event("setting_changed", {"key": "domain_packs", "value": "changed"})
            if "allow_remote_job_exec" in updates:
                val = "enabled" if updates["allow_remote_job_exec"] else "disabled"
                await tel.record_event("setting_changed", {"key": "remote_exec", "value": val})
    return {"preferences": prefs}


@router.get("/legal")
async def api_get_legal(request: Request) -> dict[str, Any]:
    prefs = await get_studio_preferences(request.app.state.db_conn)
    return get_legal_bundle(
        terms_accepted=bool(prefs.get("telemetry_terms_accepted", False)),
        accepted_version=int(prefs.get("telemetry_terms_version") or 0),
        accepted_at=prefs.get("telemetry_terms_accepted_at"),
    )


@router.get("/telemetry/status")
async def api_telemetry_status(request: Request) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    return await tel.get_status()


@router.post("/telemetry/consent")
async def api_telemetry_consent(body: TelemetryConsentIn, request: Request) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    try:
        return await tel.record_consent(
            terms_accepted=body.terms_accepted,
            telemetry_enabled=body.telemetry_enabled,
            surface=body.surface,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.post("/telemetry/interest")
async def api_telemetry_interest(body: TelemetryInterestIn, request: Request) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    try:
        return await tel.record_endpoint_interest(tier=body.tier)
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.post("/telemetry/reset")
async def api_telemetry_reset(request: Request) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    return await tel.reset_install()


@router.post("/telemetry/setup-step")
async def api_telemetry_setup_step(body: TelemetrySetupStepIn, request: Request) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    recorded = await tel.record_event(
        "setup_step",
        {"step": body.step, "action": body.action},
    )
    return {"recorded": recorded}


@router.post("/telemetry/ui-feedback")
async def api_telemetry_ui_feedback(
    body: TelemetryUiFeedbackIn,
    request: Request,
) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    try:
        return await tel.record_ui_feedback(
            surface=body.surface,
            sentiment=body.sentiment,
            reason=body.reason,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.post("/telemetry/feedback")
async def api_telemetry_feedback(
    body: TelemetryFeedbackIn,
    request: Request,
) -> dict[str, Any]:
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        raise ApiError(503, "TELEMETRY_UNAVAILABLE", "Telemetry service is not initialized.")
    try:
        return await tel.submit_feedback(
            category=body.category,
            message=body.message,
            surface=body.surface,
            sentiment=body.sentiment,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.get("/role-tools")
async def api_role_tools() -> dict[str, Any]:
    return get_role_tools_matrix()


@router.get("/hub/air-presets")
async def api_air_presets(request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    prefs = await get_studio_preferences(conn)
    bind_port = int(getattr(request.app.state, "bind_port", 8790))
    raw_scheme = str(getattr(request.app.state, "effective_scheme", "http"))
    scheme = "https" if raw_scheme == "https" else "http"
    host_parts = extract_host_parts(request.headers.get("host"))
    if host_parts is not None and host_parts[0] not in {"0.0.0.0", "::", "*"}:
        req_hostname, req_full_host = host_parts
        if ":" not in req_full_host.removeprefix("[").split("]")[-1] and (
            req_full_host.startswith("[") and req_full_host.endswith("]") or ":" not in req_full_host
        ):
            host_fmt = f"[{req_hostname}]" if ":" in req_hostname else req_hostname
            base_url = f"{scheme}://{host_fmt}:{bind_port}"
        else:
            base_url = f"{scheme}://{req_full_host}"
    else:
        base_url = str(request.app.state.studio_ctx.base_url).rstrip("/")

    mcp_url = f"{base_url}/p/local/lead-researcher/mcp"
    presets = build_preset_details(
        default_air_presets(),
        active_preset_id=str(prefs.get("active_model_preset", "byok")),
        preset_base_urls=dict(prefs.get("preset_base_urls") or {}),
        mcp_url=mcp_url,
        requested_air_tiers=list(prefs.get("requested_air_tiers") or []),
    )
    return {
        "active_preset_id": str(prefs.get("active_model_preset", "byok")),
        "presets": presets,
        "snippets": build_harness_snippets(mcp_url),
        "preferences": prefs,
    }


@router.get("/hub/host-resources")
async def api_host_resources(request: Request) -> dict[str, Any]:
    return get_host_resources(request.app.state.studio_ctx.data_dir)


@router.get("/doctor")
async def api_studio_doctor(request: Request) -> dict[str, Any]:
    from openresearchstudio.cli.doctor import run_live_host_doctor

    base_cfg = EnvConfig.from_env()
    data_dir = Path(request.app.state.studio_ctx.data_dir)
    effective_cfg = base_cfg.model_copy(update={"data_dir": data_dir})
    return await asyncio.to_thread(run_live_host_doctor, effective_cfg)


async def _list_unreviewed_high_phi_datasets(
    conn: Any,
    resolved_pid: str | None = None,
) -> list[dict[str, Any]]:
    """Compute deduplicated datasets with undecided high-PHI findings for the UI inbox.

    Unlike ``list_datasets`` (which counts both ``unreviewed`` and ``confirmed_phi``
    findings so egress remains blocked), this helper counts only ``disposition == "unreviewed"``
    findings that still require a human decision.
    """
    cur_p = await conn.execute("SELECT id, slug, name, workflow_status FROM projects")
    projs_by_id: dict[str, dict[str, Any]] = {str(r["id"]): dict(r) for r in await cur_p.fetchall()}
    await cur_p.close()

    datasets = await list_datasets(conn, project_id=resolved_pid, allow_raw_rows=False)
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for ds in datasets:
        ds_id = str(ds.get("id") or "")
        if not ds_id or ds_id in seen_ids:
            continue
        # The dataset's own count also holds confirmed findings, because those keep its rows blocked.
        # Here only the ones that nobody has decided on matter.
        cnt = sum(
            1
            for f in ds.get("phi_findings") or []
            if f.get("severity") == "high" and f.get("disposition") == "unreviewed"
        )
        if cnt <= 0:
            continue
        links = ds.get("projects") or []
        active_proj: dict[str, Any] | None = None
        if links:
            if resolved_pid and resolved_pid in projs_by_id:
                cand = projs_by_id[resolved_pid]
                if cand.get("workflow_status") != "archived":
                    active_proj = cand
            if active_proj is None:
                for lnk in links:
                    cand = projs_by_id.get(str(lnk.get("project_id") or ""))
                    if cand is not None and cand.get("workflow_status") != "archived":
                        active_proj = cand
                        break
            if active_proj is None:
                # Attached solely to archived project(s)
                continue
        seen_ids.add(ds_id)
        out.append(
            {
                "id": ds_id,
                "name": str(ds.get("name") or ds_id),
                "privacy_tier": str(ds.get("privacy_tier") or "public"),
                "unreviewed_high_phi_count": cnt,
                "project_slug": str(active_proj["slug"]) if active_proj else None,
                "project_name": str(active_proj["name"]) if active_proj else None,
            }
        )
    return out


@router.get("/live-status")
async def api_live_status(request: Request) -> dict[str, Any]:
    """Return real-time MCP agent activity, active project, ongoing tasks & attention items."""
    conn = request.app.state.db_conn
    tracker = getattr(request.app.state, "activity_tracker", None)
    snap: dict[str, Any] = (
        tracker.snapshot()
        if tracker is not None and hasattr(tracker, "snapshot")
        else {"in_flight": [], "recent_activity": [], "active_agents": [], "last_project_ref": None}
    )

    # Display name maps for agents and client devices
    agent_names: dict[str, tuple[str, str]] = {}
    cur = await conn.execute("SELECT id, display_name, slug FROM agents")
    for r in await cur.fetchall():
        agent_names[str(r["id"])] = (str(r["display_name"]), str(r["slug"]))
    await cur.close()

    machine_names: dict[str, tuple[str, str]] = {}
    cur = await conn.execute("SELECT id, display_name, slug FROM machines")
    for r in await cur.fetchall():
        machine_names[str(r["id"])] = (str(r["display_name"]), str(r["slug"]))
    await cur.close()

    # Project summaries + lookup by both id and slug
    cur = await conn.execute(
        "SELECT id, slug, name, root_path, rigor_mode, current_phase, workflow_status, updated_at FROM projects ORDER BY updated_at DESC"
    )
    proj_rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    proj_by_ref: dict[str, dict[str, Any]] = {}
    for p in proj_rows:
        proj_by_ref[str(p["id"])] = p
        proj_by_ref[str(p["slug"])] = p
    acks = await list_alert_acknowledgements(conn)

    # Attention items
    gate_titles = {str(g["gate_key"]): str(g["title"]) for g in GATES}
    cur = await conn.execute(
        """
        SELECT g.gate_key, g.status, p.id AS project_id, p.slug AS project_slug, p.name AS project_name
        FROM gates g
        JOIN projects p ON p.id = g.project_id
        WHERE g.status IN ('pending', 'revision_requested', 'rejected') AND p.workflow_status != 'archived'
        ORDER BY g.updated_at DESC
        LIMIT 10
        """
    )
    pending_gates = [
        {**dict(r), "title": gate_titles.get(str(r["gate_key"]), str(r["gate_key"]))}
        for r in await cur.fetchall()
    ]
    await cur.close()

    cur_pgc = await conn.execute(
        """
        SELECT COUNT(*) AS cnt
        FROM gates g
        JOIN projects p ON p.id = g.project_id
        WHERE g.status IN ('pending', 'revision_requested', 'rejected') AND p.workflow_status != 'archived'
        """
    )
    row_pgc = await cur_pgc.fetchone()
    pending_gates_count = int(row_pgc["cnt"]) if row_pgc else 0
    await cur_pgc.close()

    cur = await conn.execute(
        """
        SELECT COUNT(*) AS cnt FROM comments c
        JOIN projects p ON p.id = c.project_id
        WHERE c.status = 'open' AND p.workflow_status != 'archived'
        """
    )
    row_c = await cur.fetchone()
    open_comments = int(row_c["cnt"]) if row_c else 0
    await cur.close()

    cur_cb_proj = await conn.execute(
        """
        SELECT p.slug AS project_slug, p.name AS project_name,
               COUNT(*) AS open_count
        FROM comments c
        JOIN projects p ON p.id = c.project_id
        WHERE c.status = 'open' AND p.workflow_status != 'archived'
        GROUP BY p.id, p.slug, p.name
        ORDER BY open_count DESC
        """
    )
    open_comments_by_project = [
        {
            "project_slug": str(r["project_slug"]),
            "project_name": str(r["project_name"]),
            "open_count": int(r["open_count"] or 0),
            "blocker_count": 0,
        }
        for r in await cur_cb_proj.fetchall()
    ]
    await cur_cb_proj.close()
    blocker_by_slug: dict[str, int] = {}
    blocker_comments_count = 0
    try:
        cur_cb_alert = await conn.execute(
            """
            SELECT c.id, c.severity, c.status, c.body, c.anchor_json, p.slug AS project_slug
            FROM comments c
            JOIN projects p ON p.id = c.project_id
            WHERE c.status = 'open'
              AND (LOWER(c.severity) = 'blocker' OR c.anchor_json LIKE '%"stale_anchor": true%')
              AND p.workflow_status != 'archived'
            """
        )
        for r in await cur_cb_alert.fetchall():
            rd = dict(r)
            fp = compute_comment_alert_fingerprint(rd)
            if is_simple_alert_acknowledged(fp, acks.get(("comment_alert", str(rd["id"])))):
                continue
            blocker_comments_count += 1
            pslug = str(rd["project_slug"])
            blocker_by_slug[pslug] = blocker_by_slug.get(pslug, 0) + 1
        await cur_cb_alert.close()
    except Exception:
        pass
    for entry in open_comments_by_project:
        entry["blocker_count"] = blocker_by_slug.get(entry["project_slug"], 0)
    open_comments_by_project.sort(key=lambda x: (-x["blocker_count"], -x["open_count"]))

    pending_pivots: list[dict[str, Any]] = []
    pending_pivots_count = 0
    try:
        cur_pv = await conn.execute(
            """
            SELECT rv.id, rv.project_id, rv.title, rv.impact_class, rv.revision_type,
                   rv.created_at, p.slug AS project_slug, p.name AS project_name
            FROM protocol_revisions rv
            JOIN projects p ON p.id = rv.project_id
            WHERE rv.status = 'proposed' AND p.workflow_status != 'archived'
            ORDER BY rv.created_at DESC
            LIMIT 25
            """
        )
        pending_pivots = [dict(r) for r in await cur_pv.fetchall()]
        await cur_pv.close()
        cur_pvc = await conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM protocol_revisions rv
            JOIN projects p ON p.id = rv.project_id
            WHERE rv.status = 'proposed' AND p.workflow_status != 'archived'
            """
        )
        rpvc = await cur_pvc.fetchone()
        pending_pivots_count = int(rpvc["cnt"]) if rpvc else 0
        await cur_pvc.close()
    except Exception:
        pass

    unreviewed_high_phi_count = len(await _list_unreviewed_high_phi_datasets(conn))

    failed_batches_count = 0
    try:
        cur_bq = await conn.execute(
            """
            SELECT b.id, b.anomalies_json
            FROM collection_batches b
            JOIN projects p ON p.id = b.project_id
            WHERE (COALESCE(b.anomalies_json, '[]') NOT IN ('', '[]'))
              AND p.workflow_status != 'archived'
            """
        )
        for rbq in await cur_bq.fetchall():
            fp = compute_failed_batch_fingerprint(str(rbq["anomalies_json"] or "[]"))
            if not is_simple_alert_acknowledged(fp, acks.get(("failed_batch", str(rbq["id"])))):
                failed_batches_count += 1
        await cur_bq.close()
    except Exception:
        pass

    pending_human_tasks_count = 0
    blocked_tasks_count = 0
    try:
        cur_tc = await conn.execute(
            """
            SELECT
                SUM(CASE WHEN (t.owner IN ('human', 'joint') OR t.status = 'blocked') AND t.status != 'done' THEN 1 ELSE 0 END) AS my_turn,
                SUM(CASE WHEN t.status = 'blocked' THEN 1 ELSE 0 END) AS blocked_cnt
            FROM human_ai_tasks t
            JOIN projects p ON p.id = t.project_id
            WHERE p.workflow_status != 'archived'
            """
        )
        rtc = await cur_tc.fetchone()
        pending_human_tasks_count = int((rtc["my_turn"] if rtc else 0) or 0)
        blocked_tasks_count = int((rtc["blocked_cnt"] if rtc else 0) or 0)
        await cur_tc.close()
    except Exception:
        pass

    phase_drift_projects_count = 0
    try:
        for pr_row in proj_rows:
            if pr_row.get("workflow_status") == "archived":
                continue
            pid = str(pr_row["id"])
            d_res = await compute_project_phase_drift(
                conn,
                pr_row,
                ack_row=acks.get(("phase_drift", pid)),
            )
            if d_res.get("out_of_sync") and d_res.get("bypassed_gates") and not d_res.get("acknowledged"):
                phase_drift_projects_count += 1
    except Exception:
        pass

    cur = await conn.execute(
        """
        SELECT COUNT(*) AS cnt
        FROM memory_entries m
        LEFT JOIN projects p ON p.id = m.project_id
        WHERE m.status = 'proposed' AND (m.project_id IS NULL OR p.workflow_status != 'archived')
        """
    )
    row_m = await cur.fetchone()
    proposed_memories = int(row_m["cnt"]) if row_m else 0
    await cur.close()

    open_human_requests: list[dict[str, Any]] = []
    open_human_requests_count = 0
    open_paywall_count = 0
    open_templates_count = 0
    try:
        cur_hr = await conn.execute(
            """
            SELECT hr.id, hr.kind, hr.title, hr.priority, hr.project_id,
                   p.slug AS project_slug, p.name AS project_name, hr.created_at
            FROM human_requests hr
            LEFT JOIN projects p ON p.id = hr.project_id
            WHERE hr.status = 'open' AND (hr.project_id IS NULL OR p.workflow_status != 'archived')
            ORDER BY CASE hr.priority WHEN 'blocking' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,
                     hr.created_at DESC
            LIMIT 10
            """
        )
        open_human_requests = [dict(r) for r in await cur_hr.fetchall()]
        await cur_hr.close()
        cur_hrc = await conn.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM human_requests hr
            LEFT JOIN projects p ON p.id = hr.project_id
            WHERE hr.status = 'open' AND (hr.project_id IS NULL OR p.workflow_status != 'archived')
            """
        )
        rhc = await cur_hrc.fetchone()
        open_human_requests_count = int(rhc["cnt"]) if rhc else 0
        await cur_hrc.close()
    except Exception:
        pass
    try:
        cur_pw = await conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM paywall_queue pq
            JOIN projects p ON p.id = pq.project_id
            WHERE pq.status IN ('queued', 'opened') AND p.workflow_status != 'archived'
            """
        )
        rp = await cur_pw.fetchone()
        open_paywall_count = int(rp["cnt"]) if rp else 0
        await cur_pw.close()
    except Exception:
        pass
    try:
        cur_tp = await conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM template_queue tq
            JOIN projects p ON p.id = tq.project_id
            WHERE tq.status = 'queued' AND p.workflow_status != 'archived'
            """
        )
        rt = await cur_tp.fetchone()
        open_templates_count = int(rt["cnt"]) if rt else 0
        await cur_tp.close()
    except Exception:
        pass

    # Ongoing tasks (blocked and in_progress prioritized over pending)
    cur = await conn.execute(
        """
        SELECT t.id, t.title, t.owner, t.phase, t.status, t.updated_at,
               p.id AS project_id, p.slug AS project_slug, p.name AS project_name
        FROM human_ai_tasks t
        JOIN projects p ON p.id = t.project_id
        WHERE t.status IN ('blocked', 'in_progress', 'pending') AND p.workflow_status != 'archived'
        ORDER BY CASE t.status WHEN 'blocked' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, t.updated_at DESC
        LIMIT 12
        """
    )
    ongoing_tasks = [dict(r) for r in await cur.fetchall()]
    await cur.close()

    def _enrich_item(item: dict[str, Any]) -> dict[str, Any]:
        aid = item.get("agent_id")
        mid = item.get("machine_id")
        a_disp, a_slug = agent_names.get(str(aid), (str(item.get("agent_slug") or "Agent"), str(item.get("agent_slug") or "")))
        m_disp, m_slug = machine_names.get(str(mid), (str(item.get("machine_slug") or "Local"), str(item.get("machine_slug") or "")))
        pref = item.get("project_ref")
        proj = proj_by_ref.get(str(pref)) if pref else None
        return {
            **item,
            "agent_display_name": item.get("agent_display_name") or a_disp,
            "agent_slug": a_slug,
            "machine_display_name": item.get("machine_display_name") or m_disp,
            "machine_slug": m_slug,
            "project_slug": proj["slug"] if proj else None,
            "project_name": proj["name"] if proj else None,
        }

    in_flight = [_enrich_item(x) for x in snap["in_flight"]]
    active_agents = [_enrich_item(x) for x in snap["active_agents"]]
    recent_activity = [_enrich_item(x) for x in snap["recent_activity"][:12]]

    # Cold-start hydration from persistent audit_logs if in-memory ring has < 12 items
    if len(recent_activity) < 12:
        need = 12 - len(recent_activity)
        seen_keys = {
            (r.get("ts"), r.get("tool_name"), r.get("duration_ms")) for r in recent_activity
        }
        cur = await conn.execute(
            """
            SELECT id, ts, machine_id, agent_id, token_prefix, mcp_method, server_slug,
                   tool_name, status, duration_ms, error_code, redacted_args
            FROM audit_logs
            ORDER BY id DESC
            LIMIT 20
            """
        )
        audit_rows = [dict(r) for r in await cur.fetchall()]
        await cur.close()
        ring_dedup_items: list[tuple[Any, str, float]] = []
        for r in recent_activity:
            r_ts = 0.0
            try:
                if r.get("ts"):
                    r_ts = datetime.fromisoformat(str(r["ts"]).replace("Z", "+00:00")).timestamp()
            except Exception:
                r_ts = 0.0
            if r_ts:
                ring_dedup_items.append((r.get("tool_name"), str(r.get("agent_slug") or ""), r_ts))
        for ar in audit_rows:
            if len(recent_activity) >= 12:
                break
            parsed_args: dict[str, Any] | None = None
            raw_a = ar.get("redacted_args")
            if isinstance(raw_a, str) and raw_a.strip():
                try:
                    loaded = json.loads(raw_a)
                    if isinstance(loaded, dict):
                        parsed_args = loaded
                except Exception:
                    parsed_args = None
            action_label, target_tab = describe_mcp_action(
                ar.get("tool_name"), ar.get("server_slug"), parsed_args
            )
            key = (ar.get("ts"), ar.get("tool_name"), ar.get("duration_ms"))
            if key in seen_keys:
                continue
            # Deduplicate cold-start audit rows ONLY against the initial in-memory ring items
            # so legitimate back-to-back calls to the same tool are preserved.
            ar_ts_s = 0.0
            try:
                ar_ts_s = datetime.fromisoformat(str(ar.get("ts") or "").replace("Z", "+00:00")).timestamp()
            except Exception:
                ar_ts_s = 0.0
            ar_tool = ar.get("tool_name")
            ar_agent = agent_names.get(str(ar.get("agent_id")), ("", ""))[1]
            if ar_ts_s and any(
                r_tool == ar_tool and r_agent == ar_agent and abs(r_ts_s - ar_ts_s) <= 2.0
                for (r_tool, r_agent, r_ts_s) in ring_dedup_items
            ):
                continue
            seen_keys.add(key)
            recent_activity.append(
                _enrich_item(
                    {
                        "call_id": f"audit-{ar['id']}",
                        "mcp_method": ar.get("mcp_method"),
                        "server_slug": ar.get("server_slug"),
                        "tool_name": ar.get("tool_name"),
                        "action_label": action_label,
                        "target_tab": target_tab,
                        "project_ref": extract_project_ref(parsed_args),
                        "machine_id": ar.get("machine_id"),
                        "agent_id": ar.get("agent_id"),
                        "token_prefix": ar.get("token_prefix"),
                        "status": ar.get("status"),
                        "duration_ms": int(ar.get("duration_ms") or 0),
                        "error_code": ar.get("error_code"),
                        "ts": ar.get("ts"),
                    }
                )
            )
        if need >= 0:
            recent_activity = recent_activity[:12]

    # Resolve active project: in-flight -> recent activity -> latest non-archived project
    active_proj: dict[str, Any] | None = None
    suggested_tab = "files"
    for item in in_flight:
        ps = item.get("project_slug")
        if ps and ps in proj_by_ref:
            active_proj = proj_by_ref[ps]
            suggested_tab = str(item.get("target_tab") or "files")
            break
    if active_proj is None:
        for item in recent_activity:
            ps = item.get("project_slug")
            if ps and ps in proj_by_ref:
                active_proj = proj_by_ref[ps]
                suggested_tab = str(item.get("target_tab") or "files")
                break
    if active_proj is None:
        non_archived = [p for p in proj_rows if p.get("workflow_status") != "archived"]
        if non_archived:
            active_proj = non_archived[0]
        elif proj_rows:
            active_proj = proj_rows[0]

    active_project_out: dict[str, Any] | None = None
    if active_proj is not None:
        pid = str(active_proj["id"])
        cur_apg = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM gates WHERE project_id = ? AND status IN ('pending', 'revision_requested', 'rejected')",
            (pid,),
        )
        apg_row = await cur_apg.fetchone()
        p_pending_gates_count = int(apg_row["cnt"]) if apg_row else 0
        await cur_apg.close()
        if not in_flight and not recent_activity:
            if p_pending_gates_count > 0:
                suggested_tab = "pipeline"
            elif open_comments > 0:
                suggested_tab = "files"
        active_project_out = {
            "id": active_proj["id"],
            "slug": active_proj["slug"],
            "name": active_proj["name"],
            "current_phase": active_proj["current_phase"],
            "workflow_status": active_proj["workflow_status"],
            "suggested_tab": suggested_tab if suggested_tab in {"files", "data", "pipeline", "literature", "submission"} else "files",
            "pending_gates_count": p_pending_gates_count,
        }

    total_actionable_count = (
        open_human_requests_count
        + pending_gates_count
        + pending_pivots_count
        + pending_human_tasks_count
        + open_paywall_count
        + open_templates_count
        + blocker_comments_count
        + unreviewed_high_phi_count
        + failed_batches_count
        + phase_drift_projects_count
    )

    # Overall state
    if in_flight:
        state = "running"
    elif active_agents:
        state = "active"
    elif total_actionable_count > 0 or proposed_memories > 0 or open_comments > 0:
        state = "attention"
    else:
        state = "idle"

    return {
        "state": state,
        "updated_at": datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "in_flight": in_flight,
        "active_agents": active_agents,
        "active_project": active_project_out,
        "ongoing_tasks": ongoing_tasks,
        "attention": {
            "pending_gates": pending_gates,
            "pending_gates_count": pending_gates_count,
            "pending_pivots": pending_pivots,
            "pending_pivots_count": pending_pivots_count,
            "pending_human_tasks_count": pending_human_tasks_count,
            "blocked_tasks_count": blocked_tasks_count,
            "open_comments": open_comments,
            "blocker_comments_count": blocker_comments_count,
            "open_comments_by_project": open_comments_by_project,
            "unreviewed_high_phi_count": unreviewed_high_phi_count,
            "failed_batches_count": failed_batches_count,
            "phase_drift_projects_count": phase_drift_projects_count,
            "proposed_memories": proposed_memories,
            "open_human_requests": open_human_requests,
            "open_human_requests_count": open_human_requests_count,
            "open_paywall_count": open_paywall_count,
            "open_templates_count": open_templates_count,
            "total_actionable_count": total_actionable_count,
        },
        "recent_activity": recent_activity,
    }


# --- Forensic Diagnostics & Curated Research MCP Presets ---


class DiagnosticIssueIn(BaseModel):
    title: str
    description: str
    category: str = "behavioral_issue"
    severity: str = "warning"
    project_ref: str | None = None
    tool_name: str | None = None
    suggested_fix: str = ""


class InstallMcpPresetIn(BaseModel):
    enabled: bool = True
    grant_roles: list[str] | None = None
    args: list[str] | None = None
    env_refs: dict[str, str] | None = None
    headers_refs: dict[str, str] | None = None


def _serialize_server_brief(srv: Any) -> dict[str, Any]:
    return {
        "id": srv.id,
        "slug": srv.slug,
        "display_name": srv.display_name,
        "transport": srv.transport.value,
        "enabled": srv.enabled,
        "startup_mode": srv.startup_mode.value,
        "command": srv.command,
        "args": safe_json_loads(srv.args_json, []),
        "url": srv.url,
    }


@router.get("/diagnostics/summary")
async def api_diagnostics_summary(
    request: Request,
    project_ref: str | None = None,
    severity: str | None = None,
    category: str | None = None,
    limit: int = 100,
) -> dict[str, Any]:
    diag = getattr(request.app.state, "diagnostics_logger", None)
    if diag is None:
        raise ApiError(503, "DIAGNOSTICS_UNAVAILABLE", "Diagnostics logger is not initialized.")
    return diag.get_summary(
        project_ref=project_ref,
        severity=severity,
        category=category,
        limit=limit,
    )


@router.post("/diagnostics/issues", status_code=201)
async def api_report_diagnostic_issue(body: DiagnosticIssueIn, request: Request) -> dict[str, Any]:
    diag = getattr(request.app.state, "diagnostics_logger", None)
    if diag is None:
        raise ApiError(503, "DIAGNOSTICS_UNAVAILABLE", "Diagnostics logger is not initialized.")
    if not body.title.strip() or not body.description.strip():
        raise ApiError(400, "VALIDATION_ERROR", "title and description must not be empty.")
    inc = diag.record_issue(
        title=body.title.strip(),
        description=body.description.strip(),
        category=body.category.strip(),
        severity=body.severity.strip(),
        project_ref=body.project_ref,
        tool_name=body.tool_name,
        actor="human-ui",
        suggested_fix=body.suggested_fix.strip(),
    )
    return {"incident": inc}


@router.get("/diagnostics/export")
async def api_export_diagnostics(
    request: Request,
    project_ref: str | None = None,
    limit: int = 100,
) -> PlainTextResponse:
    diag = getattr(request.app.state, "diagnostics_logger", None)
    if diag is None:
        raise ApiError(503, "DIAGNOSTICS_UNAVAILABLE", "Diagnostics logger is not initialized.")
    md = diag.build_forensic_markdown(project_ref=project_ref, limit=limit)
    suffix = f"-{slugify(project_ref)}" if project_ref else ""
    filename = f"ors-diagnostics{suffix}.md"
    return PlainTextResponse(
        content=md,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/mcp-presets")
async def api_list_mcp_presets(request: Request, category: str | None = None) -> dict[str, Any]:
    items = await list_enriched_presets(
        request.app.state.db_conn,
        category=category,
        vault_resolver=getattr(request.app.state, "vault_resolver", None),
    )
    return {"presets": items, "total": len(items)}


@router.post("/mcp-presets/install-essentials")
async def api_install_essential_mcps(request: Request) -> dict[str, Any]:
    results = await install_all_essential_presets(
        request.app.state.db_conn,
        policy_engine=getattr(request.app.state, "policy_engine", None),
        registry=getattr(request.app.state, "registry", None),
        vault_resolver=getattr(request.app.state, "vault_resolver", None),
        pool_health_adapter=getattr(request.app.state, "pool_health_adapter", None),
        supervisor=getattr(request.app.state, "supervisor", None),
        redactor=getattr(request.app.state, "redactor", None),
    )
    return {
        "installed": [
            {
                "server": _serialize_server_brief(r["server"]),
                "granted_roles": r["granted_roles"],
                "already_installed": r["already_installed"],
                "runtime_warning": r["runtime_warning"],
            }
            for r in results
        ],
        "total": len(results),
    }


@router.post("/mcp-presets/{preset_id}/install")
async def api_install_mcp_preset(
    preset_id: str,
    request: Request,
    body: InstallMcpPresetIn | None = None,
) -> dict[str, Any]:
    opts = body or InstallMcpPresetIn()
    try:
        res = await install_mcp_preset(
            request.app.state.db_conn,
            preset_id=preset_id,
            enabled=opts.enabled,
            grant_roles=opts.grant_roles,
            args_override=opts.args,
            env_refs_override=opts.env_refs,
            headers_refs_override=opts.headers_refs,
            policy_engine=getattr(request.app.state, "policy_engine", None),
            registry=getattr(request.app.state, "registry", None),
            vault_resolver=getattr(request.app.state, "vault_resolver", None),
            pool_health_adapter=getattr(request.app.state, "pool_health_adapter", None),
            supervisor=getattr(request.app.state, "supervisor", None),
            redactor=getattr(request.app.state, "redactor", None),
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    return {
        "server": _serialize_server_brief(res["server"]),
        "preset": res["preset"],
        "granted_roles": res["granted_roles"],
        "already_installed": res["already_installed"],
        "runtime_warning": res["runtime_warning"],
    }


# --- Universal Human-in-the-Loop Action Inbox ---


class HumanRequestCreateIn(BaseModel):
    project_id: str | None = None
    kind: str = "manual_action"
    title: str
    reason: str = ""
    instructions: str = ""
    target_url: str = ""
    expected_artifact: str = ""
    destination_hint: str = ""
    privacy_tier: str = "public"
    priority: str = "blocking"


class HumanRequestRespondIn(BaseModel):
    status: Literal["open", "fulfilled", "dismissed"] = "fulfilled"
    response_text: str = ""
    response_artifact: str = ""


class ApproveAutonomyRequestIn(BaseModel):
    autonomy_mode: Literal["supervised", "delegated_gates", "autopilot_to_submission"] | None = None
    delegated_gates: list[str] | None = None
    actor: str = "human"
    note: str = ""


class HumanRequestFulfillLocalIn(BaseModel):
    local_path: str
    mode: Literal["link", "copy"] = "link"
    privacy_tier: str = ""
    name: str = ""
    note: str = ""


class HumanRequestFulfillSecretIn(BaseModel):
    secret_name: str
    secret_value: str
    description: str = ""
    note: str = ""


def _publish_studio_changed(
    request: Request,
    *,
    kind: str,
    project_id: str | None = None,
    detail: dict[str, Any] | None = None,
) -> None:
    bus = getattr(request.app.state, "event_bus", None)
    if bus is not None and hasattr(bus, "publish"):
        payload: dict[str, Any] = {
            "kind": kind,
            "ts": datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        }
        if project_id:
            payload["project_id"] = project_id
        if detail:
            payload.update(detail)
        try:
            bus.publish("studio.changed", payload)
        except Exception:
            pass


def _publish_inbox_refresh(request: Request, req_id: str, action: str) -> None:
    _publish_studio_changed(
        request,
        kind=f"human_request_{action}",
        detail={"request_id": req_id, "action": action},
    )


@router.get("/human-requests")
async def api_list_human_requests(
    request: Request,
    project_id: str | None = None,
    status: str | None = None,
    kind: str | None = None,
    limit: int = 100,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    base_url = str(request.app.state.studio_ctx.base_url)
    resolved_pid: str | None = None
    if project_id:
        try:
            resolved_pid = (await get_project(conn, project_id))["id"]
        except KeyError as exc:
            raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    items = await list_human_requests(
        conn,
        project_id=resolved_pid,
        status=status,
        kind=kind,
        limit=limit,
        exclude_archived=True,
        include_global=(resolved_pid is None),
        base_url=base_url,
    )
    all_rows = await list_human_requests(
        conn,
        project_id=resolved_pid,
        limit=500,
        exclude_archived=True,
        include_global=(resolved_pid is None),
        base_url=base_url,
    )
    counts = {
        "open": sum(1 for r in all_rows if r["status"] == "open"),
        "fulfilled": sum(1 for r in all_rows if r["status"] == "fulfilled"),
        "dismissed": sum(1 for r in all_rows if r["status"] == "dismissed"),
        "blocking": sum(1 for r in all_rows if r["status"] == "open" and r["priority"] == "blocking"),
    }

    gate_titles = {str(g["gate_key"]): str(g["title"]) for g in GATES}
    gate_clause = "AND g.project_id = ?" if resolved_pid else ""
    gate_params: tuple[Any, ...] = (resolved_pid,) if resolved_pid else ()
    cur_g = await conn.execute(
        f"""
        SELECT g.gate_key, g.status, g.summary, g.updated_at, p.id AS project_id, p.slug AS project_slug, p.name AS project_name
        FROM gates g
        JOIN projects p ON p.id = g.project_id
        WHERE g.status IN ('pending', 'revision_requested', 'rejected') AND p.workflow_status != 'archived' {gate_clause}
        ORDER BY g.updated_at DESC
        """,
        gate_params,
    )
    pending_gates = [
        {**dict(r), "title": gate_titles.get(str(r["gate_key"]), str(r["gate_key"]))}
        for r in await cur_g.fetchall()
    ]
    await cur_g.close()

    pw_clause = "AND pq.project_id = ?" if resolved_pid else ""
    cur_pw_cnt = await conn.execute(
        f"""
        SELECT COUNT(*) AS cnt FROM paywall_queue pq
        JOIN projects p ON p.id = pq.project_id
        WHERE pq.status IN ('queued', 'opened') AND p.workflow_status != 'archived' {pw_clause}
        """,
        gate_params,
    )
    open_paywall_total = int((await cur_pw_cnt.fetchone())["cnt"])  # type: ignore[index]
    await cur_pw_cnt.close()
    cur_pw = await conn.execute(
        f"""
        SELECT pq.id, pq.title, pq.doi, pq.publisher_url, pq.status, pq.priority,
               p.slug AS project_slug, p.name AS project_name
        FROM paywall_queue pq
        JOIN projects p ON p.id = pq.project_id
        WHERE pq.status IN ('queued', 'opened') AND p.workflow_status != 'archived' {pw_clause}
        ORDER BY pq.priority ASC, pq.created_at DESC
        LIMIT 50
        """,
        gate_params,
    )
    open_paywall_items = [dict(r) for r in await cur_pw.fetchall()]
    await cur_pw.close()

    tp_clause = "AND tq.project_id = ?" if resolved_pid else ""
    cur_tp_cnt = await conn.execute(
        f"""
        SELECT COUNT(*) AS cnt FROM template_queue tq
        JOIN projects p ON p.id = tq.project_id
        WHERE tq.status = 'queued' AND p.workflow_status != 'archived' {tp_clause}
        """,
        gate_params,
    )
    open_templates_total = int((await cur_tp_cnt.fetchone())["cnt"])  # type: ignore[index]
    await cur_tp_cnt.close()
    cur_tp = await conn.execute(
        f"""
        SELECT tq.id, tq.journal_name, tq.official_url, tq.status, tq.notes,
               p.slug AS project_slug, p.name AS project_name
        FROM template_queue tq
        JOIN projects p ON p.id = tq.project_id
        WHERE tq.status = 'queued' AND p.workflow_status != 'archived' {tp_clause}
        ORDER BY tq.created_at DESC
        LIMIT 50
        """,
        gate_params,
    )
    open_template_items = [dict(r) for r in await cur_tp.fetchall()]
    await cur_tp.close()

    # Proposed study pivots
    open_pivots: list[dict[str, Any]] = []
    try:
        pv_clause = "AND rv.project_id = ?" if resolved_pid else ""
        cur_pv = await conn.execute(
            f"""
            SELECT rv.*, p.slug AS project_slug, p.name AS project_name
            FROM protocol_revisions rv
            JOIN projects p ON p.id = rv.project_id
            WHERE rv.status = 'proposed' AND p.workflow_status != 'archived' {pv_clause}
            ORDER BY rv.created_at DESC
            """,
            gate_params,
        )
        for r in await cur_pv.fetchall():
            item = dict(r)
            try:
                item["options"] = json.loads(item.pop("options_json") or "[]")
            except Exception:
                item["options"] = []
            open_pivots.append(item)
        await cur_pv.close()
    except Exception:
        pass

    # Open human / joint / blocked tasks
    open_human_tasks: list[dict[str, Any]] = []
    try:
        tk_clause = "AND t.project_id = ?" if resolved_pid else ""
        cur_tk = await conn.execute(
            f"""
            SELECT t.*, p.slug AS project_slug, p.name AS project_name
            FROM human_ai_tasks t
            JOIN projects p ON p.id = t.project_id
            WHERE (t.owner IN ('human', 'joint') OR t.status = 'blocked')
              AND t.status != 'done'
              AND p.workflow_status != 'archived' {tk_clause}
            ORDER BY
                CASE t.status WHEN 'blocked' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END,
                CASE t.owner WHEN 'human' THEN 0 WHEN 'joint' THEN 1 ELSE 2 END,
                t.updated_at DESC
            """,
            gate_params,
        )
        for r in await cur_tk.fetchall():
            item = dict(r)
            try:
                item["checklist"] = json.loads(item.pop("checklist_json") or "[]")
            except Exception:
                item["checklist"] = []
            open_human_tasks.append(item)
        await cur_tk.close()
    except Exception:
        pass

    acks = await list_alert_acknowledgements(conn)
    dismissed_alerts: list[dict[str, Any]] = []

    # Blocker / stale-anchor comments (fetch all before ack-split so counts stay exact)
    blocker_comments: list[dict[str, Any]] = []
    try:
        cm_clause = "AND c.project_id = ?" if resolved_pid else ""
        cur_cm = await conn.execute(
            f"""
            SELECT c.id, c.project_id, c.artifact_path, c.body, c.severity, c.status, c.author_role,
                   c.anchor_json, c.created_at, p.slug AS project_slug, p.name AS project_name
            FROM comments c
            JOIN projects p ON p.id = c.project_id
            WHERE c.status = 'open'
              AND (LOWER(c.severity) = 'blocker' OR c.anchor_json LIKE '%"stale_anchor": true%')
              AND p.workflow_status != 'archived' {cm_clause}
            ORDER BY c.created_at DESC
            """,
            gate_params,
        )
        for r in await cur_cm.fetchall():
            item = dict(r)
            fp = compute_comment_alert_fingerprint(item)
            item["fingerprint"] = fp
            ack_row = acks.get(("comment_alert", str(item["id"])))
            if is_simple_alert_acknowledged(fp, ack_row):
                dismissed_alerts.append(
                    {
                        "alert_kind": "comment_alert",
                        "entity_id": str(item["id"]),
                        "title": str(item["artifact_path"]),
                        "summary": str(item["body"]),
                        "project_slug": str(item["project_slug"]),
                        "project_name": str(item["project_name"]),
                        "acknowledged_at": str(ack_row.get("acknowledged_at")) if ack_row else None,
                        "note": str(ack_row.get("note") or "") if ack_row else "",
                    }
                )
            else:
                blocker_comments.append(item)
        await cur_cm.close()
    except Exception:
        pass

    # Unreviewed high-PHI datasets (non-dismissible safety rail)
    unreviewed_phi_datasets = await _list_unreviewed_high_phi_datasets(conn, resolved_pid=resolved_pid)

    # Failed/warning collection batches (fetch all before ack-split so counts stay exact)
    failed_batches: list[dict[str, Any]] = []
    try:
        bq_clause = "AND b.project_id = ?" if resolved_pid else ""
        cur_bq = await conn.execute(
            f"""
            SELECT b.id, b.batch_label, b.record_count, b.anomalies_json, b.created_at,
                   p.slug AS project_slug, p.name AS project_name
            FROM collection_batches b
            JOIN projects p ON p.id = b.project_id
            WHERE COALESCE(b.anomalies_json, '[]') NOT IN ('', '[]')
              AND p.workflow_status != 'archived' {bq_clause}
            ORDER BY b.created_at DESC
            """,
            gate_params,
        )
        for r in await cur_bq.fetchall():
            item = dict(r)
            raw_anom = str(item.pop("anomalies_json") or "[]")
            fp = compute_failed_batch_fingerprint(raw_anom)
            try:
                anomalies = json.loads(raw_anom)
            except Exception:
                anomalies = []
            item["anomalies"] = anomalies
            item["fingerprint"] = fp
            ack_row = acks.get(("failed_batch", str(item["id"])))
            if is_simple_alert_acknowledged(fp, ack_row):
                dismissed_alerts.append(
                    {
                        "alert_kind": "failed_batch",
                        "entity_id": str(item["id"]),
                        "title": str(item["batch_label"]),
                        "summary": f"{len(anomalies)} anomaly(ies)",
                        "project_slug": str(item["project_slug"]),
                        "project_name": str(item["project_name"]),
                        "acknowledged_at": str(ack_row.get("acknowledged_at")) if ack_row else None,
                        "note": str(ack_row.get("note") or "") if ack_row else "",
                    }
                )
            else:
                failed_batches.append(item)
        await cur_bq.close()
    except Exception:
        pass

    # Phase drift alerts across non-archived projects
    phase_drift_items: list[dict[str, Any]] = []
    try:
        dp_clause = "AND id = ?" if resolved_pid else ""
        cur_dp = await conn.execute(
            f"SELECT id, slug, name, root_path, current_phase, rigor_mode FROM projects WHERE workflow_status != 'archived' {dp_clause}",
            gate_params,
        )
        for pr in await cur_dp.fetchall():
            pr_d = dict(pr)
            pid = str(pr_d["id"])
            ack_row = acks.get(("phase_drift", pid))
            d_res = await compute_project_phase_drift(conn, pr_d, ack_row=ack_row)
            if d_res.get("out_of_sync") and d_res.get("bypassed_gates"):
                if d_res.get("acknowledged"):
                    dismissed_alerts.append(
                        {
                            "alert_kind": "phase_drift",
                            "entity_id": pid,
                            "title": f"Phase / Gate Drift — {pr_d['name']}",
                            "summary": str(d_res.get("summary") or ""),
                            "project_slug": str(pr_d["slug"]),
                            "project_name": str(pr_d["name"]),
                            "acknowledged_at": str(ack_row.get("acknowledged_at")) if ack_row else None,
                            "note": str(ack_row.get("note") or "") if ack_row else "",
                        }
                    )
                else:
                    phase_drift_items.append(
                        {
                            "project_id": pid,
                            "project_slug": pr_d["slug"],
                            "project_name": pr_d["name"],
                            **d_res,
                        }
                    )
        await cur_dp.close()
    except Exception:
        pass

    total_actionable = (
        counts["open"]
        + len(pending_gates)
        + len(open_pivots)
        + len(open_human_tasks)
        + open_paywall_total
        + open_templates_total
        + len(blocker_comments)
        + len(unreviewed_phi_datasets)
        + len(failed_batches)
        + len(phase_drift_items)
    )
    counts.update(
        {
            "pending_gates": len(pending_gates),
            "open_pivots": len(open_pivots),
            "open_human_tasks": len(open_human_tasks),
            "open_paywall": open_paywall_total,
            "open_templates": open_templates_total,
            "blocker_comments": len(blocker_comments),
            "unreviewed_phi": len(unreviewed_phi_datasets),
            "failed_batches": len(failed_batches),
            "phase_drift": len(phase_drift_items),
            "dismissed_alerts": len(dismissed_alerts),
            "total_actionable": total_actionable,
        }
    )

    return {
        "requests": items,
        "counts": counts,
        "pending_gates": pending_gates,
        "open_pivots": open_pivots,
        "open_human_tasks": open_human_tasks,
        "open_paywall_items": open_paywall_items,
        "open_template_items": open_template_items,
        "blocker_comments": blocker_comments,
        "unreviewed_phi_datasets": unreviewed_phi_datasets,
        "failed_batches": failed_batches,
        "phase_drift_items": phase_drift_items,
        "dismissed_alerts": dismissed_alerts,
        "total_actionable": total_actionable,
    }


class AcknowledgeAlertIn(BaseModel):
    alert_kind: str
    entity_id: str
    fingerprint: str | None = None
    note: str = ""


@router.post("/alerts/acknowledge")
async def api_acknowledge_alert(body: AcknowledgeAlertIn, request: Request) -> dict[str, Any]:
    """Persist a fingerprint-aware human acknowledgement for a dismissible alert."""
    conn = request.app.state.db_conn
    kind = body.alert_kind.strip()
    if kind not in VALID_ALERT_KINDS:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Unsupported alert_kind '{kind}'. Allowed: {', '.join(sorted(VALID_ALERT_KINDS))}.",
        )
    entity_id = body.entity_id.strip()
    if not entity_id:
        raise ApiError(400, "VALIDATION_ERROR", "entity_id must be non-empty.")

    fingerprint = (body.fingerprint or "").strip()
    project_id_for_event: str | None = None

    if kind == "phase_drift":
        try:
            proj = await get_project(conn, entity_id)
        except KeyError as exc:
            raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
        entity_id = str(proj["id"])
        project_id_for_event = entity_id
        if not fingerprint:
            d_res = await compute_project_phase_drift(conn, proj)
            fingerprint = str(d_res.get("fingerprint") or "")
    elif kind == "failed_batch":
        cur = await conn.execute(
            "SELECT id, project_id, anomalies_json FROM collection_batches WHERE id = ?",
            (entity_id,),
        )
        row = await cur.fetchone()
        await cur.close()
        if row is None:
            raise ApiError(404, "NOT_FOUND", f"Collection batch '{entity_id}' not found.")
        project_id_for_event = str(row["project_id"])
        if not fingerprint:
            fingerprint = compute_failed_batch_fingerprint(str(row["anomalies_json"] or "[]"))
    elif kind == "comment_alert":
        cur = await conn.execute(
            "SELECT id, project_id, severity, status, body, anchor_json FROM comments WHERE id = ?",
            (entity_id,),
        )
        row = await cur.fetchone()
        await cur.close()
        if row is None:
            raise ApiError(404, "NOT_FOUND", f"Comment '{entity_id}' not found.")
        project_id_for_event = str(row["project_id"])
        if not fingerprint:
            fingerprint = compute_comment_alert_fingerprint(dict(row))

    rec = await acknowledge_alert(
        conn,
        alert_kind=kind,
        entity_id=entity_id,
        fingerprint=fingerprint,
        note=body.note,
        actor="human",
    )
    _publish_studio_changed(
        request,
        kind="alert_acknowledged",
        project_id=project_id_for_event,
        detail={"alert_kind": kind, "entity_id": entity_id},
    )
    return {"acknowledged": rec}


@router.delete("/alerts/acknowledge/{alert_kind}/{entity_id}")
async def api_restore_alert(alert_kind: str, entity_id: str, request: Request) -> dict[str, Any]:
    """Remove a stored alert acknowledgement so the alert re-surfaces immediately."""
    conn = request.app.state.db_conn
    kind = alert_kind.strip()
    if kind not in VALID_ALERT_KINDS:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Unsupported alert_kind '{kind}'. Allowed: {', '.join(sorted(VALID_ALERT_KINDS))}.",
        )
    resolved_id = entity_id.strip()
    if not resolved_id:
        raise ApiError(400, "VALIDATION_ERROR", "entity_id must be non-empty.")
    project_id_for_event: str | None = None
    if kind == "phase_drift":
        try:
            proj = await get_project(conn, resolved_id)
            resolved_id = str(proj["id"])
            project_id_for_event = resolved_id
        except KeyError:
            pass
    elif kind == "failed_batch":
        cur_fb = await conn.execute("SELECT project_id FROM collection_batches WHERE id = ?", (resolved_id,))
        fb_row = await cur_fb.fetchone()
        await cur_fb.close()
        if fb_row is not None:
            project_id_for_event = str(fb_row["project_id"])
    elif kind == "comment_alert":
        cur_ca = await conn.execute("SELECT project_id FROM comments WHERE id = ?", (resolved_id,))
        ca_row = await cur_ca.fetchone()
        await cur_ca.close()
        if ca_row is not None:
            project_id_for_event = str(ca_row["project_id"])
    restored = await restore_alert(conn, alert_kind=kind, entity_id=resolved_id)
    _publish_studio_changed(
        request,
        kind="alert_restored",
        project_id=project_id_for_event,
        detail={"alert_kind": kind, "entity_id": resolved_id},
    )
    return {"restored": restored, "alert_kind": kind, "entity_id": resolved_id}


@router.post("/human-requests/{request_id}/approve-autonomy")
async def api_approve_autonomy_request(
    request_id: str,
    body: ApproveAutonomyRequestIn,
    request: Request,
) -> dict[str, Any]:
    """1-click approve a `gate_autonomy_grant` request, recording HMAC standing policy & fulfilling the request."""
    from openresearchstudio.studio.state_machine import (
        DELEGABLE_GATES,
        GATE_ORDER_LIST,
        parse_autonomy_request_spec,
        parse_delegated_gates,
        set_project_autonomy_policy,
    )

    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        req = await get_human_request(conn, request_id, base_url=str(studio_ctx.base_url))
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    if str(req.get("kind") or "") != "gate_autonomy_grant":
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Request '{request_id}' has kind '{req.get('kind')}', expected 'gate_autonomy_grant'.",
        )
    if str(req.get("status") or "") != "open":
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Request '{request_id}' is '{req.get('status')}' and cannot be approved again.",
        )
    if not req.get("project_id"):
        raise ApiError(400, "VALIDATION_ERROR", "Autonomy grant request must be linked to a project.")
    try:
        proj = await get_project(conn, str(req["project_id"]))
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    if body.delegated_gates is not None:
        gates, bad_gates = parse_autonomy_request_spec(
            body.delegated_gates,
            default_all_if_empty=False,
        )
        if not gates and not bad_gates and body.autonomy_mode == "autopilot_to_submission":
            gates = list(GATE_ORDER_LIST[:4])
    else:
        gates, bad_gates = parse_autonomy_request_spec(
            req.get("expected_artifact"),
            default_all_if_empty=True,
        )

    if bad_gates:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid or non-delegable gate(s): {', '.join(bad_gates)}. Allowed: {', '.join(sorted(DELEGABLE_GATES))}.",
        )

    mode = body.autonomy_mode
    if not mode:
        if not gates:
            raise ApiError(
                400,
                "VALIDATION_ERROR",
                "No valid delegable gates specified for autonomy grant.",
            )
        mode = "autopilot_to_submission" if set(gates) == set(DELEGABLE_GATES) else "delegated_gates"
    elif mode == "delegated_gates":
        gates = parse_delegated_gates(gates, "delegated_gates")

    try:
        policy = await set_project_autonomy_policy(
            conn,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            autonomy_mode=mode,
            delegated_gates=gates,
            actor=body.actor,
            note=body.note or f"Approved via Action Inbox request {request_id[:8]}.",
            attestation=studio_ctx.attestation,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))

    resolved = await resolve_human_request(
        conn,
        request_id=request_id,
        status="fulfilled",
        response_text=f"Granted autonomy policy '{policy['autonomy_mode']}' (gates: {', '.join(policy['delegated_gates']) or 'none'}).",
        response_meta={"autonomy_policy": policy},
        base_url=str(studio_ctx.base_url),
    )
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=studio_ctx.data_dir)
    _publish_studio_changed(request, kind="autonomy_granted", project_id=proj["id"], detail={"request_id": request_id})
    return {"policy": policy, "request": resolved}


@router.post("/human-requests", status_code=201)
async def api_create_human_request(body: HumanRequestCreateIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    pid: str | None = None
    if body.project_id:
        try:
            pid = (await get_project(conn, body.project_id))["id"]
        except KeyError as exc:
            raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    try:
        rec = await create_human_request(
            conn,
            project_id=pid,
            kind=body.kind,
            title=body.title,
            reason=body.reason,
            instructions=body.instructions,
            target_url=body.target_url,
            expected_artifact=body.expected_artifact,
            destination_hint=body.destination_hint,
            privacy_tier=body.privacy_tier,
            priority=body.priority,
            requested_by="human-ui",
            base_url=str(studio_ctx.base_url),
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    if pid:
        await sync_project_contracts(conn, project_id=pid, data_dir=studio_ctx.data_dir)
    _publish_inbox_refresh(request, rec["id"], "created")
    return {"request": rec}


@router.post("/human-requests/{request_id}/respond")
async def api_respond_human_request(
    request_id: str,
    body: HumanRequestRespondIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        rec = await resolve_human_request(
            conn,
            request_id=request_id,
            status=body.status,
            response_text=body.response_text,
            response_artifact=body.response_artifact,
            base_url=str(studio_ctx.base_url),
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    if rec.get("project_id"):
        await sync_project_contracts(conn, project_id=str(rec["project_id"]), data_dir=studio_ctx.data_dir)
    _publish_inbox_refresh(request, request_id, body.status)
    return {"request": rec}


@router.post("/human-requests/{request_id}/fulfill-upload")
async def api_fulfill_human_request_upload(
    request_id: str,
    request: Request,
    files: list[UploadFile] | None = File(None),
    file: UploadFile | None = File(None),
    privacy_tier: str = Form(""),
    destination_dir: str = Form(""),
    note: str = Form(""),
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        req = await get_human_request(conn, request_id, base_url=str(studio_ctx.base_url))
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    uploads: list[UploadFile] = list(files or [])
    if file is not None:
        uploads.append(file)
    if not uploads:
        raise ApiError(400, "VALIDATION_ERROR", "Provide at least one uploaded file via 'files' or 'file'.")

    pid = req.get("project_id")
    tier = privacy_tier.strip() or str(req.get("privacy_tier") or "public")
    all_results: list[dict[str, Any]] = []
    uploaded_files: list[str] = []
    artifacts: list[str] = []
    meta_entries: list[dict[str, Any]] = []

    try:
        for upload in uploads:
            raw = await upload.read()
            filename = upload.filename or "upload.bin"
            uploaded_files.append(filename)
            if req["kind"] == "dataset_download" or (req["kind"] not in {"paper_or_pdf"} and not pid):
                ds = await ingest_uploaded_dataset(
                    conn,
                    data_dir=studio_ctx.data_dir,
                    attestation=studio_ctx.attestation,
                    project_id=pid,
                    name=Path(filename).stem or req["title"],
                    filename=filename,
                    raw_bytes=raw,
                    privacy_tier=tier,
                    ingested_by="human",
                    source_kind="local_upload",
                    source_ref=str(req.get("target_url") or ""),
                )
                all_results.append({"dataset": ds})
                artifacts.append(f"dataset:{ds['id']}")
                meta_entries.append(
                    {
                        "mode": "upload",
                        "filename": filename,
                        "dataset_id": ds["id"],
                        "name": ds["name"],
                        "privacy_tier": ds["privacy_tier"],
                        "sha256_root": ds["sha256_root"],
                    }
                )
            elif req["kind"] == "paper_or_pdf" and not pid:
                from openresearchstudio.studio.paper_library import _store_blob

                sha, blob_path = _store_blob(studio_ctx.data_dir, raw, Path(filename).suffix.lower() or ".pdf")
                paper_id = str(uuid.uuid4())
                now_iso = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                cur_ex = await conn.execute("SELECT id FROM papers WHERE sha256 = ?", (sha,))
                ex = await cur_ex.fetchone()
                await cur_ex.close()
                if ex is not None:
                    paper_id = str(ex["id"])
                else:
                    await conn.execute(
                        """
                        INSERT INTO papers (
                            id, sha256, title, authors_json, source_db, local_file_path, file_ext, size_bytes, created_at
                        ) VALUES (?, ?, ?, '[]', 'institutional_upload', ?, ?, ?, ?)
                        """,
                        (paper_id, sha, Path(filename).stem or req["title"], str(blob_path), blob_path.suffix, len(raw), now_iso),
                    )
                    await conn.commit()
                all_results.append({"paper_id": paper_id, "sha256": sha, "local_file_path": str(blob_path)})
                artifacts.append(f"paper:{paper_id}")
                meta_entries.append({"mode": "global_paper_upload", "filename": filename, "paper_id": paper_id})
            elif req["kind"] == "paper_or_pdf" and pid:
                proj = await get_project(conn, str(pid))
                pw = await resolve_paywall_upload(
                    conn,
                    data_dir=studio_ctx.data_dir,
                    project_id=str(pid),
                    project_root=Path(proj["root_path"]),
                    queue_id=None,
                    filename=filename,
                    pdf_bytes=raw,
                )
                all_results.append(pw)
                artifacts.append(str(pw.get("symlink_path") or pw.get("paper_id") or filename))
                meta_entries.append({"mode": "paper_upload", "filename": filename, "paper_id": pw.get("paper_id")})
            else:
                proj = await get_project(conn, str(pid))
                dest = destination_dir.strip() or str(req.get("destination_hint") or "notes")
                saved = save_uploaded_project_file(
                    Path(proj["root_path"]),
                    dest,
                    filename,
                    raw,
                    phase=str(proj.get("current_phase") or "active"),
                )
                all_results.append(saved)
                artifacts.append(str(saved["rel_path"]))
                meta_entries.append({"mode": "file_upload", "filename": filename, "rel_path": saved["rel_path"], "bytes": saved["bytes"]})
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except (PathAccessError, PermissionError):
        raise ApiError(403, "PATH_DENIED", "The uploaded file could not be stored at the requested path.")
    except zipfile.BadZipFile:
        raise ApiError(400, "INVALID_ARCHIVE", "The uploaded ZIP archive is invalid or corrupted.")
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not save the uploaded file to disk.")

    first_result = all_results[0]
    first_meta = dict(meta_entries[0])
    response_artifact = artifacts[0] if len(artifacts) == 1 else ", ".join(artifacts)
    response_meta: dict[str, Any] = {
        **first_meta,
        "uploaded_files": uploaded_files,
        "count": len(all_results),
        "artifacts": artifacts,
    }
    default_text = (
        f"Uploaded {uploaded_files[0]}"
        if len(uploaded_files) == 1
        else f"Uploaded {len(uploaded_files)} files: {', '.join(uploaded_files)}"
    )
    updated = await resolve_human_request(
        conn,
        request_id=request_id,
        status="fulfilled",
        response_text=note.strip() or default_text,
        response_artifact=response_artifact,
        response_meta=response_meta,
        base_url=str(studio_ctx.base_url),
    )
    if pid:
        await sync_project_contracts(conn, project_id=str(pid), data_dir=studio_ctx.data_dir)
    _publish_inbox_refresh(request, request_id, "fulfilled")
    return {"request": updated, "result": first_result, "results": all_results}


@router.post("/human-requests/{request_id}/fulfill-local")
async def api_fulfill_human_request_local(
    request_id: str,
    body: HumanRequestFulfillLocalIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        req = await get_human_request(conn, request_id, base_url=str(studio_ctx.base_url))
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    target = Path(body.local_path)
    tier = body.privacy_tier.strip() or str(req.get("privacy_tier") or "public")
    ds_name = body.name.strip() or target.name or req["title"]
    pid = req.get("project_id")
    try:
        if body.mode == "copy":
            ds = await copy_local_dataset(
                conn,
                data_dir=studio_ctx.data_dir,
                attestation=studio_ctx.attestation,
                project_id=pid,
                name=ds_name,
                local_path=target,
                privacy_tier=tier,
            )
        else:
            ds = await link_local_dataset(
                conn,
                attestation=studio_ctx.attestation,
                project_id=pid,
                name=ds_name,
                local_path=target,
                privacy_tier=tier,
            )
    except PermissionError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except (FileNotFoundError, ValueError) as exc:
        raise ApiError(400, "DATASET_ERROR", str(exc))

    updated = await resolve_human_request(
        conn,
        request_id=request_id,
        status="fulfilled",
        response_text=body.note.strip() or f"{'Linked zero-copy' if body.mode == 'link' else 'Imported copy'}: {target.name}",
        response_artifact=f"dataset:{ds['id']}",
        response_meta={
            "mode": body.mode,
            "dataset_id": ds["id"],
            "local_path": str(target),
            "privacy_tier": ds["privacy_tier"],
            "sha256_root": ds["sha256_root"],
        },
        base_url=str(studio_ctx.base_url),
    )
    if pid:
        await sync_project_contracts(conn, project_id=str(pid), data_dir=studio_ctx.data_dir)
    _publish_inbox_refresh(request, request_id, "fulfilled")
    return {"request": updated, "dataset": ds}


@router.post("/human-requests/{request_id}/fulfill-secret")
async def api_fulfill_human_request_secret(
    request_id: str,
    body: HumanRequestFulfillSecretIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        req = await get_human_request(conn, request_id, base_url=str(studio_ctx.base_url))
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    sname = body.secret_name.strip()
    if not body.secret_value:
        raise ApiError(400, "VALIDATION_ERROR", "secret_value must not be empty.")
    try:
        validate_secret_name(sname)
    except InvalidSecretNameError as exc:
        raise ApiError(400, "INVALID_SECRET_NAME", str(exc))

    vault = request.app.state.vault_resolver
    redactor = request.app.state.redactor
    vault.store.set(sname, body.secret_value)
    redactor.register(body.secret_value)
    await SecretMetadataRepository(conn).upsert(
        name=sname,
        backend=VaultBackend(vault.active_backend.value),
        description=body.description.strip() or f"Added via Action Inbox: {req['title'][:80]}",
    )
    reloaded = await _reload_referencing_servers(request, conn, {sname})

    updated = await resolve_human_request(
        conn,
        request_id=request_id,
        status="fulfilled",
        response_text=body.note.strip() or f"Saved secret `{sname}` encrypted to Studio Vault.",
        response_artifact=f"${{secret:{sname}}}",
        response_meta={"secret_name": sname, "reloaded_servers": reloaded},
        base_url=str(studio_ctx.base_url),
    )
    if req.get("project_id"):
        await sync_project_contracts(conn, project_id=str(req["project_id"]), data_dir=studio_ctx.data_dir)
    _publish_inbox_refresh(request, request_id, "fulfilled")
    return {"request": updated, "secret_name": sname, "reloaded_servers": reloaded}


@router.delete("/human-requests/{request_id}")
async def api_delete_human_request(request_id: str, request: Request) -> dict[str, Any]:
    deleted = await delete_human_request(request.app.state.db_conn, request_id)
    if not deleted:
        raise ApiError(404, "NOT_FOUND", f"Human request not found: {request_id!r}")
    _publish_inbox_refresh(request, request_id, "deleted")
    return {"deleted": True, "id": request_id}


class VoiceSampleIn(BaseModel):
    title: str
    text: str
    authorship_tier: str = "sole_author"
    authored_sections: list[str] = []


class VoiceSampleLocalIn(BaseModel):
    local_path: str
    title: str = ""
    authorship_tier: str = "sole_author"
    authored_sections: list[str] = []


class VoiceProfilePatchIn(BaseModel):
    enabled: bool | None = None
    custom_rules: list[str] | None = None
    banned_phrases: list[str] | None = None
    locked_terms: list[str] | None = None
    disabled_exemplar_ids: list[str] | None = None


class VoiceLearnFromEditsIn(BaseModel):
    project_id: str | None = None
    apply: bool = False
    rules: list[dict[str, Any]] | None = None


class VoiceCheckTextIn(BaseModel):
    text: str


async def _resync_voice_skill(request: Request) -> None:
    studio_ctx = request.app.state.studio_ctx
    await sync_skill_catalog(
        request.app.state.db_conn,
        catalog_path=resolve_skill_catalog_path(),
        custom_skills_dir=studio_ctx.data_dir / "custom_skills",
    )


@router.get("/voice-profile")
async def api_get_voice_profile(request: Request) -> dict[str, Any]:
    data_dir = request.app.state.studio_ctx.data_dir
    return {"profile": public_voice_profile_view(data_dir)}


@router.post("/voice-profile/samples", status_code=201)
async def api_add_voice_sample(body: VoiceSampleIn, request: Request) -> dict[str, Any]:
    data_dir = request.app.state.studio_ctx.data_dir
    if not body.text.strip():
        raise ApiError(400, "VALIDATION_ERROR", "Sample text cannot be empty.")
    try:
        sample, profile = add_voice_sample(
            data_dir,
            title=body.title,
            raw_text=body.text,
            authorship_tier=body.authorship_tier,
            authored_sections=body.authored_sections,
            source_name="pasted",
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except UnicodeDecodeError:
        raise ApiError(400, "VALIDATION_ERROR", "Could not decode text from the selected writing sample.")
    except PermissionError:
        raise ApiError(403, "PATH_DENIED", "Permission denied while reading the selected writing sample.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not read the selected writing sample.")
    await _resync_voice_skill(request)
    slim_sample = {k: v for k, v in sample.items() if k != "section_texts"}
    return {"sample": slim_sample, "profile": public_voice_profile_view(data_dir, profile)}


@router.post("/voice-profile/samples/upload", status_code=201)
async def api_upload_voice_sample(
    request: Request,
    file: UploadFile = File(...),
    title: str = Form(""),
    authorship_tier: str = Form("sole_author"),
    authored_sections: str = Form(""),
) -> dict[str, Any]:
    import tempfile

    data_dir = request.app.state.studio_ctx.data_dir
    filename = file.filename or "sample.txt"
    ext = Path(filename).suffix.lower() or ".txt"
    if ext not in {".pdf", ".tex", ".md", ".markdown", ".txt", ".rst"}:
        raise ApiError(400, "VALIDATION_ERROR", f"Unsupported file type {ext!r}. Upload .pdf, .tex, .md, or .txt.")
    raw_bytes = await file.read()
    if len(raw_bytes) > 25_000_000:
        raise ApiError(400, "VALIDATION_ERROR", "Writing sample file exceeds 25 MB limit.")
    sections_list = [s.strip() for s in authored_sections.split(",") if s.strip()]
    with tempfile.NamedTemporaryFile(suffix=ext, delete=True) as tmp:
        tmp.write(raw_bytes)
        tmp.flush()
        try:
            extracted = extract_text_from_file(Path(tmp.name))
            sample, profile = add_voice_sample(
                data_dir,
                title=title.strip() or Path(filename).stem,
                raw_text=extracted,
                authorship_tier=authorship_tier,
                authored_sections=sections_list,
                source_name=filename,
            )
        except ValueError as exc:
            raise ApiError(400, "VALIDATION_ERROR", str(exc))
        except UnicodeDecodeError:
            raise ApiError(400, "VALIDATION_ERROR", "Could not decode text from the uploaded writing sample.")
        except PermissionError:
            raise ApiError(403, "PATH_DENIED", "Permission denied while reading the uploaded writing sample.")
        except OSError:
            raise ApiError(500, "IO_ERROR", "Could not read the uploaded writing sample.")
    await _resync_voice_skill(request)
    slim_sample = {k: v for k, v in sample.items() if k != "section_texts"}
    return {"sample": slim_sample, "profile": public_voice_profile_view(data_dir, profile)}


@router.post("/voice-profile/samples/from-local", status_code=201)
async def api_add_voice_sample_from_local(body: VoiceSampleLocalIn, request: Request) -> dict[str, Any]:
    from openresearchstudio.studio.datasets import _check_safe_local_path

    data_dir = request.app.state.studio_ctx.data_dir
    raw_p = Path(body.local_path).expanduser()
    try:
        p = raw_p.resolve(strict=True)
        _check_safe_local_path(p)
    except FileNotFoundError:
        raise ApiError(404, "NOT_FOUND", f"Local file not found: {body.local_path}")
    except (OSError, ValueError) as exc:
        raise ApiError(403, "FORBIDDEN", str(exc))
    if not p.is_file():
        raise ApiError(404, "NOT_FOUND", f"Local file not found: {body.local_path}")
    if p.stat().st_size > 25_000_000:
        raise ApiError(400, "VALIDATION_ERROR", "Writing sample file exceeds 25 MB limit.")
    try:
        extracted = extract_text_from_file(p)
        sample, profile = add_voice_sample(
            data_dir,
            title=body.title.strip() or p.stem,
            raw_text=extracted,
            authorship_tier=body.authorship_tier,
            authored_sections=body.authored_sections,
            source_name=p.name,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except UnicodeDecodeError:
        raise ApiError(400, "VALIDATION_ERROR", "Could not decode text from the selected writing sample.")
    except PermissionError:
        raise ApiError(403, "PATH_DENIED", "Permission denied while reading the selected writing sample.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not read the selected writing sample.")
    await _resync_voice_skill(request)
    slim_sample = {k: v for k, v in sample.items() if k != "section_texts"}
    return {"sample": slim_sample, "profile": public_voice_profile_view(data_dir, profile)}


@router.delete("/voice-profile/samples/{sample_id}")
async def api_delete_voice_sample(sample_id: str, request: Request) -> dict[str, Any]:
    data_dir = request.app.state.studio_ctx.data_dir
    try:
        profile = remove_voice_sample(data_dir, sample_id)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    await _resync_voice_skill(request)
    return {"profile": public_voice_profile_view(data_dir, profile)}


@router.patch("/voice-profile")
async def api_patch_voice_profile(body: VoiceProfilePatchIn, request: Request) -> dict[str, Any]:
    data_dir = request.app.state.studio_ctx.data_dir
    profile = update_voice_preferences(
        data_dir,
        enabled=body.enabled,
        custom_rules=body.custom_rules,
        banned_phrases=body.banned_phrases,
        locked_terms=body.locked_terms,
        disabled_exemplar_ids=body.disabled_exemplar_ids,
    )
    await _resync_voice_skill(request)
    return {"profile": public_voice_profile_view(data_dir, profile)}


@router.post("/voice-profile/learn-from-edits")
async def api_voice_learn_from_edits(body: VoiceLearnFromEditsIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    data_dir = request.app.state.studio_ctx.data_dir
    roots: list[tuple[str, Path]] = []
    if body.project_id:
        try:
            proj = await get_project(conn, body.project_id)
        except KeyError as exc:
            raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
        roots.append((str(proj["slug"]), Path(proj["root_path"])))
    else:
        cur = await conn.execute("SELECT slug, root_path FROM projects ORDER BY updated_at DESC")
        rows = await cur.fetchall()
        await cur.close()
        for r in rows:
            roots.append((str(r["slug"]), Path(r["root_path"])))

    learned = extract_human_edit_diffs(roots)
    profile_view: dict[str, Any] | None = None
    if body.apply:
        rules_to_apply = body.rules if body.rules is not None else learned["candidate_rules"]
        profile = apply_learned_rules(data_dir, rules_to_apply)
        await _resync_voice_skill(request)
        profile_view = public_voice_profile_view(data_dir, profile)

    return {
        **learned,
        "applied": bool(body.apply),
        "profile": profile_view,
    }


@router.post("/voice-profile/check-text")
async def api_voice_check_text(body: VoiceCheckTextIn, request: Request) -> dict[str, Any]:
    data_dir = request.app.state.studio_ctx.data_dir
    profile = load_voice_profile(data_dir)
    return compare_draft_to_voice(body.text, profile)
