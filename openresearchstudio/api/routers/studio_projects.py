"""Studio REST API routers: projects, datasets, files, typing lock, gates, tasks, pivots & git."""

from __future__ import annotations

import asyncio
import csv
import json
import re
import tempfile
import uuid
import zipfile
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, Request, UploadFile
from pydantic import BaseModel, Field

from openresearchstudio.api.errors import ApiError, clean_key_error, safe_json_loads
from openresearchstudio.studio.alerts import list_alert_acknowledgements
from openresearchstudio.studio.comments import mark_deleted_file_comments_stale
from openresearchstudio.studio.data_grading import discover_datasets, grade_csv_pilot
from openresearchstudio.studio.dataset_mining import mine_literature_datasets
from openresearchstudio.studio.datasets import (
    attach_dataset_to_project,
    browse_local_fs,
    copy_local_dataset,
    decide_dataset_phi_finding,
    detach_dataset_from_project,
    find_tabular_file_for_pilot,
    get_dataset,
    ingest_uploaded_dataset,
    link_local_dataset,
    list_datasets,
    log_collection_batch_qc,
    move_dataset_between_projects,
    rescan_dataset_phi,
    unregister_dataset,
    update_dataset,
)
from openresearchstudio.studio.domain_inference import parse_secondary_domain_packs
from openresearchstudio.studio.journals import list_domain_packs
from openresearchstudio.studio.paper_library import list_project_papers, resolve_paywall_upload
from openresearchstudio.studio.path_security import PathAccessError, resolve_within_root
from openresearchstudio.studio.projects import (
    append_decision_log,
    create_project,
    create_project_folder,
    delete_project,
    delete_project_path,
    get_head_commit,
    get_project,
    inspect_git_commit,
    list_git_commits,
    list_project_directories,
    list_project_files,
    list_projects,
    move_project_path,
    revert_git_commit,
    safe_read_project_file,
    save_uploaded_project_file,
    set_project_pinned,
    sync_project_contracts,
    touch_project_updated_at,
    update_project,
    write_project_file_guarded,
)
from openresearchstudio.studio.provenance import record_provenance_snapshot
from openresearchstudio.studio.state_machine import (
    DELEGABLE_GATES,
    GATES,
    STAGE_ORDER,
    STAGES,
    VALID_AUTONOMY_MODES,
    VALID_GATE_KEYS,
    VALID_RIGOR_MODES,
    compute_project_phase_drift,
    decide_study_pivot,
    get_gates,
    propose_study_pivot,
    revoke_delegated_gates,
    set_project_autonomy_policy,
)
from openresearchstudio.studio.workspace_links import (
    PhiLinkBlockedError,
    build_registered_symlink_map,
    list_workspace_links,
    normalize_workspace_rel_path,
    unlink_workspace_artifact,
    workspace_link_overlaps,
)

router = APIRouter(prefix="/studio", tags=["studio-core"])


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _publish_studio_changed(
    request: Request,
    *,
    kind: str,
    project_id: str | None = None,
    detail: dict[str, Any] | None = None,
) -> None:
    bus = getattr(request.app.state, "event_bus", None)
    if bus is not None and hasattr(bus, "publish"):
        payload: dict[str, Any] = {"kind": kind, "ts": _now()}
        if project_id:
            payload["project_id"] = project_id
        if detail:
            payload.update(detail)
        try:
            bus.publish("studio.changed", payload)
        except Exception:
            pass


class CreateProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    slug: str | None = None
    domain_pack: str | None = None
    secondary_domain_packs: list[str] | None = None
    deliverable_type: str = "paper"
    rigor_mode: str = "standard"
    autonomy_mode: str | None = None
    delegated_gates: list[str] | None = None


class AutonomyPolicyIn(BaseModel):
    autonomy_mode: Literal["supervised", "delegated_gates", "autopilot_to_submission"]
    delegated_gates: list[str] = []
    actor: str = "human"
    note: str = ""


class ProjectPatchIn(BaseModel):
    name: str | None = None
    description: str | None = None
    workflow_status: str | None = None
    rigor_mode: str | None = None
    deliverable_type: str | None = None
    current_phase: str | None = None
    domain_pack: str | None = None
    secondary_domain_packs: list[str] | None = None


class ProjectPinIn(BaseModel):
    pinned: bool | None = None


class DiscoverDatasetsIn(BaseModel):
    query: str = Field(min_length=1, max_length=200)
    limit_per_source: int = Field(default=4, ge=1, le=20)


class MineLiteratureDatasetsIn(BaseModel):
    query: str = Field(default="", max_length=200)
    project_id: str | None = None
    include_saved_papers: bool = True
    limit_per_source: int = Field(default=8, ge=1, le=20)


class DatasetPatchIn(BaseModel):
    privacy_tier: str | None = None
    name: str | None = None
    phi_attestation: dict[str, Any] | None = None
    column_tags: dict[str, str] | None = None
    rationale: str = ""


class PhiFindingDecisionIn(BaseModel):
    decision: str  # 'dismissed_fp' | 'confirmed_phi' | 'remediated'
    note: str = ""
    column: str | None = None
    escalate_dataset: bool = False


class AttachDatasetProjectIn(BaseModel):
    project_id: str
    role: str = "primary"


class MachineClearanceIn(BaseModel):
    clearance_tier: Literal["cloud", "zdr", "local-only", "hipaa-baa-verified"]


class PivotDecisionIn(BaseModel):
    decision: Literal["approved", "rejected"]
    chosen_option: str = ""
    actor: str = "human"


class WriteFileIn(BaseModel):
    rel_path: str
    content: str
    commit_message: str | None = None


class FolderIn(BaseModel):
    rel_path: str


class MovePathIn(BaseModel):
    from_path: str
    to_path: str


class HeartbeatIn(BaseModel):
    rel_path: str
    editor_id: str = "human"


class GateDecisionIn(BaseModel):
    decision: str  # 'approved' | 'waived' | 'rejected' | 'revision_requested'
    reviewer: str = "human"
    note: str = ""
    advance_to_stage: bool = False


class LinkDatasetIn(BaseModel):
    name: str
    local_path: str
    project_id: str | None = None
    privacy_tier: str = "deidentified"
    phi_attestation: dict[str, Any] | None = None


class IngestLocalDatasetIn(BaseModel):
    local_path: str
    name: str = ""
    project_id: str | None = None
    privacy_tier: str = "deidentified"
    mode: Literal["link", "copy"] = "link"
    phi_attestation: dict[str, Any] | None = None


class MoveDatasetIn(BaseModel):
    from_project_id: str | None = None
    to_project_id: str


class TaskIn(BaseModel):
    title: str
    description: str = ""
    owner: str = "human"
    phase: str | None = None
    category: str = "general"
    status: str = "pending"
    checklist: list[dict[str, Any]] = []


class TaskPatchIn(BaseModel):
    title: str | None = None
    description: str | None = None
    owner: str | None = None
    phase: str | None = None
    category: str | None = None
    status: str | None = None
    checklist: list[dict[str, Any]] | None = None


class PivotIn(BaseModel):
    title: str
    rationale: str = ""
    impact_class: str = "Class B"
    revision_type: str = "pivot"
    options: list[dict[str, Any]] = []


class BatchQcIn(BaseModel):
    batch_label: str
    record_count: int = 0
    metrics: dict[str, Any] = {}
    anomalies: list[str] = []
    advice_markdown: str = ""
    dataset_id: str | None = None


@router.get("/projects")
async def api_list_projects(request: Request, light: bool = False) -> dict[str, Any]:
    return {"projects": await list_projects(request.app.state.db_conn, light=light)}


@router.post("/projects/{project_ref}/pin")
async def api_pin_project(
    project_ref: str,
    request: Request,
    body: ProjectPinIn | None = None,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        current = await get_project(conn, project_ref)
        target_pinned = (
            (not bool(current.get("pinned")))
            if body is None or body.pinned is None
            else bool(body.pinned)
        )
        proj = await set_project_pinned(conn, current["id"], target_pinned)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    _publish_studio_changed(
        request,
        kind="project_pinned",
        project_id=proj["id"],
        detail={"pinned": proj["pinned"]},
    )
    return {"project": proj}


@router.post("/projects", status_code=201)
async def api_create_project(body: CreateProjectIn, request: Request) -> dict[str, Any]:
    try:
        dp_dir = request.app.state.studio_ctx.domain_packs_dir
        installed_packs = {p["id"] for p in list_domain_packs(dp_dir)}
        raw_dp = (body.domain_pack or "").strip()
        if raw_dp and raw_dp.lower() not in {"auto", "general"} and raw_dp not in installed_packs:
            raise ValueError(
                f"Invalid domain_pack {body.domain_pack!r}; expected 'auto', 'general', or one of {sorted(installed_packs)}."
            )
        cleaned_sec: list[str] | None = None
        if body.secondary_domain_packs is not None:
            cleaned_sec = parse_secondary_domain_packs(body.secondary_domain_packs)
            bad_sec = [s for s in cleaned_sec if s not in installed_packs]
            if bad_sec:
                raise ValueError(
                    f"Invalid secondary_domain_packs {bad_sec!r}; expected subset of {sorted(installed_packs)}."
                )
        # Validate autonomy policy BEFORE scaffolding on disk / DB to avoid orphaned projects.
        if body.autonomy_mode is not None:
            clean_mode = body.autonomy_mode.strip()
            if clean_mode not in VALID_AUTONOMY_MODES:
                raise ValueError(
                    f"Invalid autonomy_mode {body.autonomy_mode!r}; expected one of {sorted(VALID_AUTONOMY_MODES)}."
                )
        if body.delegated_gates:
            bad_dg = [str(g) for g in body.delegated_gates if str(g) not in DELEGABLE_GATES]
            if bad_dg:
                raise ValueError(
                    f"Invalid or non-delegable gate(s) {bad_dg!r}; allowed: {sorted(DELEGABLE_GATES)}."
                )
        clean_rigor = (body.rigor_mode or "standard").strip().lower()
        if clean_rigor not in VALID_RIGOR_MODES:
            raise ValueError(
                f"Invalid rigor_mode {body.rigor_mode!r}; expected one of {sorted(VALID_RIGOR_MODES)}."
            )
        proj = await create_project(
            request.app.state.db_conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            name=body.name,
            description=body.description,
            slug=body.slug,
            domain_pack=body.domain_pack,
            secondary_domain_packs=cleaned_sec,
            domain_packs_dir=dp_dir,
            deliverable_type=body.deliverable_type,
            rigor_mode=clean_rigor,
        )
        if body.autonomy_mode and body.autonomy_mode != "supervised":
            await set_project_autonomy_policy(
                request.app.state.db_conn,
                project_id=proj["id"],
                project_root=Path(proj["root_path"]),
                autonomy_mode=body.autonomy_mode,
                delegated_gates=body.delegated_gates,
                actor="human",
                note="Selected at project creation.",
                attestation=request.app.state.studio_ctx.attestation,
            )
            proj = await get_project(request.app.state.db_conn, proj["id"])
        diag = getattr(request.app.state, "diagnostics_logger", None)
        if diag is not None and hasattr(diag, "register_project"):
            diag.register_project(proj["id"], proj["slug"], proj["root_path"])
        _publish_studio_changed(request, kind="project_created", project_id=proj["id"])
        tel = getattr(request.app.state, "telemetry", None)
        if tel is not None:
            with suppress(Exception):
                from openresearchstudio.telemetry.vocab import (
                    normalize_autonomy_mode,
                    normalize_domain_pack,
                )

                await tel.record_event(
                    "project_created",
                    {
                        "autonomy_mode": normalize_autonomy_mode(str(proj.get("autonomy_mode") or "supervised")),
                        "domain_pack": normalize_domain_pack(str(proj.get("domain_pack") or "")),
                    },
                )
        return {"project": proj}
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.get("/projects/{project_ref}")
async def api_get_project(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    gates = await get_gates(conn, proj["id"])
    commits = list_git_commits(Path(proj["root_path"]), limit=20)
    cur = await conn.execute(
        "SELECT * FROM protocol_revisions WHERE project_id = ? ORDER BY created_at DESC",
        (proj["id"],),
    )
    revs = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    for rv in revs:
        rv["options"] = safe_json_loads(rv.pop("options_json", None), [])
    cb = await conn.execute(
        "SELECT * FROM collection_batches WHERE project_id = ? ORDER BY created_at DESC",
        (proj["id"],),
    )
    batches = [dict(r) for r in await cb.fetchall()]
    await cb.close()
    for b in batches:
        b["metrics"] = safe_json_loads(b.pop("metrics_json", None), {})
        b["anomalies"] = safe_json_loads(b.pop("anomalies_json", None), [])
    papers_count = 0
    try:
        cp = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM project_papers WHERE project_id = ?", (proj["id"],)
        )
        prow = await cp.fetchone()
        papers_count = int(prow["cnt"]) if prow else 0
        await cp.close()
    except Exception:
        papers_count = 0
    drift_acks = await list_alert_acknowledgements(conn, "phase_drift")
    phase_drift = await compute_project_phase_drift(
        conn,
        proj,
        ack_row=drift_acks.get(("phase_drift", str(proj["id"]))),
        gates=gates,
        papers_count=papers_count,
    )
    proj["papers_count"] = papers_count
    proj["phase_drift"] = phase_drift
    return {
        "project": proj,
        "gates": gates,
        "commits": commits,
        "revisions": revs,
        "batches": batches,
        "phase_drift": phase_drift,
    }


@router.patch("/projects/{project_ref}")
async def api_update_project(project_ref: str, body: ProjectPatchIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await update_project(
            conn,
            id_or_slug=project_ref,
            data_dir=request.app.state.studio_ctx.data_dir,
            name=body.name,
            description=body.description,
            workflow_status=body.workflow_status,
            deliverable_type=body.deliverable_type,
        )
        changes: list[str] = []
        if body.rigor_mode is not None:
            rm = body.rigor_mode.strip().lower()
            if rm not in VALID_RIGOR_MODES:
                raise ValueError(f"Invalid rigor_mode {body.rigor_mode!r}; expected one of {sorted(VALID_RIGOR_MODES)}.")
            await conn.execute("UPDATE projects SET rigor_mode = ?, updated_at = ? WHERE id = ?", (rm, _now(), proj["id"]))
            changes.append(f"rigor_mode → `{rm}`")
        if body.current_phase is not None:
            ph = body.current_phase.strip()
            if ph not in STAGES:
                raise ValueError(f"Invalid current_phase {body.current_phase!r}; expected one of {list(STAGES)}.")
            await conn.execute("UPDATE projects SET current_phase = ?, updated_at = ? WHERE id = ?", (ph, _now(), proj["id"]))
            changes.append(f"current_phase → `{ph}` (human override)")
        active_primary = str(proj["domain_pack"])
        installed_packs = {p["id"] for p in list_domain_packs(request.app.state.studio_ctx.domain_packs_dir)}
        if body.domain_pack is not None:
            dp = body.domain_pack.strip()
            valid_packs = installed_packs | {"general"}
            if dp not in valid_packs:
                raise ValueError(f"Invalid domain_pack {body.domain_pack!r}; expected one of {sorted(valid_packs)}.")
            await conn.execute("UPDATE projects SET domain_pack = ?, updated_at = ? WHERE id = ?", (dp, _now(), proj["id"]))
            active_primary = dp
            changes.append(f"domain_pack → `{dp}`")
            if body.secondary_domain_packs is None:
                filtered_sec = parse_secondary_domain_packs(
                    proj.get("secondary_domain_packs"),
                    primary=active_primary,
                )
                if filtered_sec != proj.get("secondary_domain_packs"):
                    await conn.execute(
                        "UPDATE projects SET secondary_domain_packs_json = ?, updated_at = ? WHERE id = ?",
                        (json.dumps(filtered_sec), _now(), proj["id"]),
                    )
        if body.secondary_domain_packs is not None:
            cleaned_sec = parse_secondary_domain_packs(body.secondary_domain_packs, primary=active_primary)
            bad_sec = [s for s in cleaned_sec if s not in installed_packs]
            if bad_sec:
                raise ValueError(
                    f"Invalid secondary_domain_packs {bad_sec!r}; expected subset of {sorted(installed_packs)}."
                )
            await conn.execute(
                "UPDATE projects SET secondary_domain_packs_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(cleaned_sec), _now(), proj["id"]),
            )
            changes.append(f"secondary_domain_packs → `{cleaned_sec}`")
        if changes:
            await conn.commit()
            await append_decision_log(Path(proj["root_path"]), "Project settings updated by human: " + ", ".join(changes))
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
            proj = await get_project(conn, proj["id"])
        _publish_studio_changed(request, kind="project_updated", project_id=proj["id"])
        return {"project": proj}
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.delete("/projects/{project_ref}")
async def api_delete_project(
    project_ref: str,
    request: Request,
    delete_files: bool = False,
) -> dict[str, Any]:
    try:
        res = await delete_project(
            request.app.state.db_conn,
            id_or_slug=project_ref,
            delete_files=delete_files,
            data_dir=request.app.state.studio_ctx.data_dir,
        )
        _publish_studio_changed(request, kind="project_deleted", project_id=str(res.get("deleted") or ""))
        return res
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PathAccessError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))


@router.get("/projects/{project_ref}/files")
async def api_list_files(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    root = Path(proj["root_path"])
    reg = await build_registered_symlink_map(
        conn,
        root,
        proj["id"],
        clearance="local-only",
        include_datasets=False,
        include_workspace_links=True,
        data_dir=studio_ctx.data_dir,
    )
    return {
        "files": list_project_files(
            root,
            expand_symlink_roots=reg.dir_expand_map or None,
            workspace_link_rels=reg.workspace_link_rels or None,
        ),
        "directories": list_project_directories(root),
        "workspace_links": await list_workspace_links(conn, proj["id"]),
        "root_path": str(root.resolve()),
    }


@router.get("/projects/{project_ref}/file")
async def api_read_file(project_ref: str, path: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
        root = Path(proj["root_path"])
        norm = normalize_workspace_rel_path(path)
        reg = await build_registered_symlink_map(
            conn,
            root,
            proj["id"],
            clearance="local-only",
            include_datasets=(norm == "data" or norm.startswith("data/")),
            include_workspace_links=True,
            data_dir=studio_ctx.data_dir,
        )
        matched = reg.resolve_read_target(root, norm, data_dir=studio_ctx.data_dir)
        if matched is not None:
            resolved_target, _ = matched
            data = safe_read_project_file(
                root,
                norm,
                allow_registered_symlink=True,
                allowed_symlink_roots=[resolved_target],
            )
            data["is_linked_external"] = True
            data["read_only"] = True
            return data
        return safe_read_project_file(root, path)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", f"File not found: {path}") from exc
    except PhiLinkBlockedError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc)) from exc
    except (PathAccessError, PermissionError) as exc:
        raise ApiError(403, "PATH_DENIED", "Access to this path is not allowed.") from exc


@router.get("/projects/{project_ref}/file-raw")
async def api_read_file_raw(
    project_ref: str,
    path: str,
    request: Request,
    download: bool = False,
) -> Any:
    from fastapi.responses import FileResponse

    conn = request.app.state.db_conn
    studio_ctx = request.app.state.studio_ctx
    try:
        proj = await get_project(conn, project_ref)
        proj_root = Path(proj["root_path"])
        norm = normalize_workspace_rel_path(path)
        try:
            target = resolve_within_root(proj_root, norm)
        except PathAccessError as exc:
            reg = await build_registered_symlink_map(
                conn,
                proj_root,
                proj["id"],
                clearance="local-only",
                include_datasets=(norm == "data" or norm.startswith("data/")),
                include_workspace_links=True,
                data_dir=studio_ctx.data_dir,
            )
            matched = reg.resolve_read_target(proj_root, norm, data_dir=studio_ctx.data_dir)
            if matched is not None:
                target, _ = matched
            elif norm.startswith("literature/pdfs/"):
                cand = proj_root / norm
                papers_root = (studio_ctx.data_dir / "library" / "papers").resolve()
                resolved = cand.resolve() if cand.is_symlink() else None
                if resolved is not None and resolved.is_relative_to(papers_root):
                    target = resolved
                else:
                    raise exc
            else:
                raise exc
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PhiLinkBlockedError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc)) from exc
    except (PathAccessError, PermissionError) as exc:
        raise ApiError(403, "PATH_DENIED", "Access to this path is not allowed.") from exc
    if not target.exists() or not target.is_file():
        raise ApiError(404, "NOT_FOUND", f"File not found: {path}")
    safe_headers = {
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
    }
    if download:
        return FileResponse(
            target,
            filename=target.name,
            content_disposition_type="attachment",
            headers={"X-Content-Type-Options": "nosniff"},
        )
    return FileResponse(target, headers=safe_headers)


@router.post("/projects/{project_ref}/folders", status_code=201)
async def api_create_folder(project_ref: str, body: FolderIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = create_project_folder(Path(proj["root_path"]), body.rel_path)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PathAccessError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except FileExistsError as exc:
        raise ApiError(409, "FILE_EXISTS", str(exc) or "A file with this name already exists.")
    except PermissionError:
        raise ApiError(403, "PATH_DENIED", "Permission denied while creating the folder.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not create the folder on disk.")
    await touch_project_updated_at(conn, proj["id"], commit=True)
    return res


@router.post("/projects/{project_ref}/file-move")
async def api_move_file(project_ref: str, body: MovePathIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        ws_links = await list_workspace_links(conn, proj["id"])
        norm_from = normalize_workspace_rel_path(body.from_path)
        norm_to = normalize_workspace_rel_path(body.to_path)
        for lk in ws_links:
            lp = str(lk["rel_path"]).strip("/")
            if workspace_link_overlaps(lp, norm_from) or workspace_link_overlaps(lp, norm_to):
                raise ApiError(
                    403,
                    "WORKSPACE_LINK_READ_ONLY",
                    f"Move overlaps read-only external workspace link '{lp}'. Unlink it first.",
                )
        res = move_project_path(
            Path(proj["root_path"]),
            norm_from,
            norm_to,
            actor_role="human",
            phase=str(proj["current_phase"]),
        )
    except ApiError:
        raise
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PathAccessError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except (FileExistsError, ValueError) as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))

    old_p = str(res["from_path"])
    new_p = str(res["to_path"])
    await conn.execute(
        "UPDATE comments SET artifact_path = ? WHERE project_id = ? AND artifact_path = ?",
        (new_p, proj["id"], old_p),
    )
    prefix = old_p + "/"
    await conn.execute(
        "UPDATE comments SET artifact_path = ? || substr(artifact_path, ?) WHERE project_id = ? AND artifact_path LIKE ?",
        (new_p + "/", len(prefix) + 1, proj["id"], prefix + "%"),
    )
    await touch_project_updated_at(conn, proj["id"], commit=False)
    await conn.commit()
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    return res


@router.delete("/projects/{project_ref}/file")
async def api_delete_file(
    project_ref: str,
    path: str,
    request: Request,
    recursive: bool = False,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        norm_del = normalize_workspace_rel_path(path)
        ws_links = await list_workspace_links(conn, proj["id"])
        exact_link = next((lk for lk in ws_links if str(lk["rel_path"]).strip("/") == norm_del), None)
        if exact_link is not None:
            link_rel = str(exact_link["rel_path"]).strip("/")
            unlink_res = await unlink_workspace_artifact(
                conn,
                project_id=proj["id"],
                project_root=Path(proj["root_path"]),
                rel_path=link_rel,
                actor_role="human",
                phase=str(proj["current_phase"]),
            )
            await mark_deleted_file_comments_stale(conn, project_id=proj["id"], artifact_path=link_rel)
            await touch_project_updated_at(conn, proj["id"], commit=True)
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
            _publish_studio_changed(request, kind="file_deleted", project_id=proj["id"])
            return {"status": "ok", "deleted": link_rel, "unlinked_external": True, **unlink_res}
        for lk in ws_links:
            lp = str(lk["rel_path"]).strip("/")
            if workspace_link_overlaps(lp, norm_del):
                raise ApiError(
                    403,
                    "WORKSPACE_LINK_READ_ONLY",
                    f"Cannot delete '{norm_del}' because it overlaps read-only external link '{lp}'. "
                    "Unlink the top-level link first.",
                )
        res = delete_project_path(
            Path(proj["root_path"]),
            norm_del,
            recursive=recursive,
            actor_role="human",
            phase=str(proj["current_phase"]),
        )
    except ApiError:
        raise
    except (KeyError, FileNotFoundError) as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except PathAccessError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await mark_deleted_file_comments_stale(conn, project_id=proj["id"], artifact_path=str(res.get("deleted") or path))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="file_deleted", project_id=proj["id"])
    return res


@router.post("/projects/{project_ref}/file-upload", status_code=201)
async def api_upload_project_file(
    project_ref: str,
    request: Request,
    file: UploadFile = File(...),
    dir_path: str = Form(""),
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    norm_dir = dir_path.strip().replace("\\", "/").strip("/")
    fname = file.filename or "upload.bin"
    try:
        proj = await get_project(conn, project_ref)
        raw = await file.read()
        # For PDFs uploaded directly to literature/pdfs/, delegate straight to
        # resolve_paywall_upload so we store ONE deduplicated blob + symlink (no duplicate copy).
        if norm_dir == "literature/pdfs" and Path(fname).suffix.lower() == ".pdf":
            resolve_within_root(Path(proj["root_path"]), norm_dir)
            pw_res = await resolve_paywall_upload(
                conn,
                data_dir=request.app.state.studio_ctx.data_dir,
                project_id=proj["id"],
                project_root=Path(proj["root_path"]),
                queue_id=None,
                filename=fname,
                pdf_bytes=raw,
            )
            await touch_project_updated_at(conn, proj["id"], commit=True)
            await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
            _publish_studio_changed(request, kind="file_uploaded", project_id=proj["id"], detail={"dir_path": norm_dir})
            return {
                "rel_path": str(pw_res.get("symlink_path") or f"literature/pdfs/{fname}"),
                "bytes": len(raw),
                "synced_paper": pw_res,
            }
        res = save_uploaded_project_file(
            Path(proj["root_path"]),
            norm_dir,
            fname,
            raw,
            phase=str(proj["current_phase"]),
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PathAccessError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))

    # Cross-path upload sync using canonical saved rel_path.
    saved_rel = str(res.get("rel_path") or "").replace("\\", "/").strip("/")
    canon_dir = str(Path(saved_rel).parent.as_posix()) if "/" in saved_rel else ""
    safe_name = Path(saved_rel).name or fname
    extra: dict[str, Any] = {}
    if (
        canon_dir in {"manuscript/template", "manuscript/templates"}
        or canon_dir.startswith(("manuscript/template/", "manuscript/templates/"))
    ):
        cur_t = await conn.execute(
            "SELECT id, journal_name FROM template_queue WHERE project_id = ? AND status = 'queued'",
            (proj["id"],),
        )
        t_rows = [dict(r) for r in await cur_t.fetchall()]
        await cur_t.close()
        synced_ids: list[str] = []
        fname_l = safe_name.lower()
        now_ts = _now()
        for tr in t_rows:
            j_toks = [w for w in re.findall(r"[a-z0-9]+", str(tr.get("journal_name") or "").lower()) if len(w) > 3]
            if len(t_rows) == 1 or (j_toks and any(w in fname_l for w in j_toks)):
                await conn.execute(
                    """
                    UPDATE template_queue
                    SET status = 'uploaded',
                        uploaded_path = ?,
                        notes = COALESCE(notes, '') || ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (saved_rel, f" [Uploaded via Files UI: {safe_name}]", now_ts, tr["id"]),
                )
                synced_ids.append(str(tr["id"]))
        if synced_ids:
            await conn.commit()
            extra["synced_templates"] = synced_ids
    elif canon_dir == "data" or canon_dir.startswith("data/"):
        extra["phi_warning"] = (
            "File saved directly under data/. Register it via Data Organization to compute SHA-256 "
            "integrity hashes, assign a privacy tier, and run PHI scanning."
        )

    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="file_uploaded", project_id=proj["id"], detail={"dir_path": canon_dir})
    return {**res, **extra}


@router.put("/projects/{project_ref}/file")
async def api_write_file(project_ref: str, body: WriteFileIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        ws_links = await list_workspace_links(conn, proj["id"])
        ws_rels = {str(lk["rel_path"]).strip("/") for lk in ws_links}
        norm_wr = normalize_workspace_rel_path(body.rel_path)
        for lp in ws_rels:
            if norm_wr == lp or norm_wr.startswith(f"{lp}/"):
                raise ApiError(
                    403,
                    "WORKSPACE_LINK_READ_ONLY",
                    f"'{norm_wr}' is inside read-only external workspace link '{lp}' and cannot be edited in Studio.",
                )
        res = write_project_file_guarded(
            project=proj,
            rel_path=norm_wr,
            content=body.content,
            collision_guard=request.app.state.studio_ctx.collision_guard,
            actor_role="human",
            commit_message=body.commit_message or f"human edit: {body.rel_path}",
            bypass_typing_guard=True,
            read_only_symlink_roots=ws_rels or None,
        )
    except ApiError:
        raise
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PathAccessError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except PermissionError as exc:
        msg = str(exc)
        code = "WORKSPACE_LINK_READ_ONLY" if "WORKSPACE_LINK_READ_ONLY" in msg else "PATH_DENIED"
        raise ApiError(403, code, msg)
    except IsADirectoryError:
        raise ApiError(400, "IS_A_DIRECTORY", "The target path is a folder, not a file.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not save the file to disk.")
    request.app.state.studio_ctx.collision_guard.release(proj["id"], body.rel_path)
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    return res


@router.post("/projects/{project_ref}/typing-heartbeat")
async def api_typing_heartbeat(project_ref: str, body: HeartbeatIn, request: Request) -> dict[str, Any]:
    try:
        proj = await get_project(request.app.state.db_conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    guard = request.app.state.studio_ctx.collision_guard
    guard.record_human_edit(proj["id"], body.rel_path, editor_id=body.editor_id)
    return {"ok": True, "grace_ms": guard.grace_ms}


@router.get("/projects/{project_ref}/commits/{commit_sha}")
async def api_inspect_commit(project_ref: str, commit_sha: str, request: Request) -> dict[str, Any]:
    try:
        proj = await get_project(request.app.state.db_conn, project_ref)
        return inspect_git_commit(Path(proj["root_path"]), commit_sha)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "COMMIT_ERROR", str(exc))


@router.post("/projects/{project_ref}/commits/{commit_sha}/revert")
async def api_revert_commit(project_ref: str, commit_sha: str, request: Request) -> dict[str, Any]:
    try:
        proj = await get_project(request.app.state.db_conn, project_ref)
        res = revert_git_commit(Path(proj["root_path"]), commit_sha)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except (ValueError, RuntimeError) as exc:
        raise ApiError(400, "REVERT_ERROR", str(exc))
    await touch_project_updated_at(request.app.state.db_conn, proj["id"], commit=True)
    return res


@router.post("/projects/{project_ref}/gates/{gate_key}/decide")
async def api_decide_gate(project_ref: str, gate_key: str, body: GateDecisionIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    if gate_key not in VALID_GATE_KEYS:
        raise ApiError(400, "INVALID_GATE_KEY", f"Unknown gate_key {gate_key!r}; expected one of {sorted(VALID_GATE_KEYS)}.")
    if body.decision not in {"approved", "waived", "rejected", "revision_requested"}:
        raise ApiError(400, "INVALID_DECISION", "decision must be approved, waived, rejected, or revision_requested")
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    now = _now()
    att = request.app.state.studio_ctx.attestation
    payload = {
        "project_id": proj["id"],
        "gate_key": gate_key,
        "decision": body.decision,
        "reviewer": body.reviewer,
        "note": body.note,
        "decided_at": now,
    }
    sig = att.sign(payload)
    att_id = str(uuid.uuid4())
    await conn.execute(
        """
        INSERT INTO attestations (id, project_id, action_type, subject_id, actor, payload_json, signature_hmac, key_fp, created_at)
        VALUES (?, ?, 'gate_decision', ?, ?, ?, ?, ?, ?)
        """,
        (att_id, proj["id"], gate_key, body.reviewer, json.dumps(payload), sig, att.key_fingerprint, now),
    )
    await conn.execute(
        """
        UPDATE gates
        SET status = ?, reviewer_note = ?, decided_by = ?, decided_at = ?, attestation_id = ?, updated_at = ?
        WHERE project_id = ? AND gate_key = ?
        """,
        (body.decision, body.note, body.reviewer, now, att_id, now, proj["id"], gate_key),
    )
    advanced_to: str | None = None
    if body.advance_to_stage and body.decision in {"approved", "waived"}:
        meta = next((g for g in GATES if g["gate_key"] == gate_key), None)
        if meta and meta.get("unlocks_stage"):
            cand = str(meta["unlocks_stage"])
            cur_phase = str(proj.get("current_phase") or "init")
            # Forward-only: never regress current_phase backward when re-approving an earlier gate.
            if STAGE_ORDER.get(cand, 0) > STAGE_ORDER.get(cur_phase, 0):
                advanced_to = cand
                await conn.execute(
                    "UPDATE projects SET current_phase = ?, updated_at = ? WHERE id = ?",
                    (advanced_to, now, proj["id"]),
                )
    if not advanced_to:
        await conn.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, proj["id"]),
        )
    await conn.commit()
    if body.decision in {"rejected", "revision_requested"}:
        await revoke_delegated_gates(conn, proj["id"], [gate_key])

    # Record tamper-evident provenance snapshot on gate approval or waiver
    snap = None
    if body.decision in {"approved", "waived"}:
        git_sha = get_head_commit(Path(proj["root_path"]))
        snap = await record_provenance_snapshot(
            conn,
            snapshot_id=str(uuid.uuid4()),
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            trigger=f"gate_{body.decision}:{gate_key}",
            git_commit_sha=git_sha,
            note=body.note,
        )
    await append_decision_log(
        Path(proj["root_path"]),
        f"Gate `{gate_key}` marked **{body.decision}** by `{body.reviewer}` (HMAC `{sig[:12]}`). {body.note}"
        + (f" Advanced phase to `{advanced_to}`." if advanced_to else ""),
    )
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="gate_decided", project_id=proj["id"], detail={"gate_key": gate_key, "decision": body.decision})
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            from openresearchstudio.telemetry.vocab import normalize_gate_id, normalize_phase

            dec = (
                "bypassed"
                if body.decision == "waived"
                else body.decision
                if body.decision in {"approved", "rejected", "revision_requested"}
                else "approved"
            )
            await tel.record_event("gate_decided", {"decision": dec, "gate_id": normalize_gate_id(gate_key)})
            if advanced_to:
                await tel.record_event(
                    "phase_advanced",
                    {
                        "from_phase": normalize_phase(str(proj.get("current_phase") or "init")),
                        "to_phase": normalize_phase(advanced_to),
                    },
                )
    return {
        "gate_key": gate_key,
        "status": body.decision,
        "attestation_id": att_id,
        "signature_hmac": sig,
        "snapshot": snap,
        "advanced_to_stage": advanced_to,
    }


@router.put("/projects/{project_ref}/autonomy")
async def api_update_autonomy_policy(
    project_ref: str,
    body: AutonomyPolicyIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    try:
        policy = await set_project_autonomy_policy(
            conn,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            autonomy_mode=body.autonomy_mode,
            delegated_gates=body.delegated_gates,
            actor=body.actor,
            note=body.note,
            attestation=request.app.state.studio_ctx.attestation,
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="autonomy_updated", project_id=proj["id"], detail={"autonomy_mode": policy["autonomy_mode"]})
    return {"policy": policy}


@router.get("/tasks")
async def api_list_all_tasks(
    request: Request,
    owner: str | None = None,
    status: str | None = None,
    phase: str | None = None,
    category: str | None = None,
    project_ref: str | None = None,
    q: str = "",
    include_done: bool = False,
    my_turn: bool = False,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    clauses: list[str] = ["p.workflow_status != 'archived'"]
    params: list[Any] = []
    if project_ref:
        try:
            proj = await get_project(conn, project_ref)
            clauses.append("t.project_id = ?")
            params.append(proj["id"])
        except KeyError as exc:
            raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    if my_turn:
        clauses.append("t.owner IN ('human', 'joint')")
        clauses.append("t.status != 'done'")
    else:
        if owner and owner != "all":
            clauses.append("t.owner = ?")
            params.append(owner)
        if status and status != "all":
            clauses.append("t.status = ?")
            params.append(status)
        elif not include_done:
            clauses.append("t.status != 'done'")
    if phase and phase != "all":
        clauses.append("t.phase = ?")
        params.append(phase)
    if category and category != "all":
        clauses.append("t.category = ?")
        params.append(category)
    if q.strip():
        like = f"%{q.strip().lower()}%"
        clauses.append("(LOWER(t.title) LIKE ? OR LOWER(t.description) LIKE ?)")
        params.extend([like, like])
    cur = await conn.execute(
        f"""
        SELECT t.*, p.slug AS project_slug, p.name AS project_name, p.current_phase AS project_phase
        FROM human_ai_tasks t
        JOIN projects p ON p.id = t.project_id
        WHERE {' AND '.join(clauses)}
        ORDER BY
            CASE t.status WHEN 'blocked' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END,
            CASE t.owner WHEN 'human' THEN 0 WHEN 'joint' THEN 1 ELSE 2 END,
            t.updated_at DESC
        """,
        params,
    )
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    for r in rows:
        r["checklist"] = safe_json_loads(r.pop("checklist_json", None), [])
    return {"tasks": rows, "total": len(rows)}


@router.get("/projects/{project_ref}/tasks")
async def api_list_tasks(
    project_ref: str,
    request: Request,
    owner: str | None = None,
    status: str | None = None,
    phase: str | None = None,
    category: str | None = None,
    q: str = "",
    include_done: bool = True,
    my_turn: bool = False,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    clauses: list[str] = ["project_id = ?"]
    params: list[Any] = [proj["id"]]
    if my_turn:
        clauses.append("owner IN ('human', 'joint')")
        clauses.append("status != 'done'")
    else:
        if owner and owner != "all":
            clauses.append("owner = ?")
            params.append(owner)
        if status and status != "all":
            clauses.append("status = ?")
            params.append(status)
        elif not include_done:
            clauses.append("status != 'done'")
    if phase and phase != "all":
        clauses.append("phase = ?")
        params.append(phase)
    if category and category != "all":
        clauses.append("category = ?")
        params.append(category)
    if q.strip():
        like = f"%{q.strip().lower()}%"
        clauses.append("(LOWER(title) LIKE ? OR LOWER(description) LIKE ?)")
        params.extend([like, like])
    cur = await conn.execute(
        f"""
        SELECT * FROM human_ai_tasks
        WHERE {' AND '.join(clauses)}
        ORDER BY
            CASE status WHEN 'blocked' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END,
            CASE owner WHEN 'human' THEN 0 WHEN 'joint' THEN 1 ELSE 2 END,
            phase ASC,
            updated_at DESC
        """,
        params,
    )
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    for r in rows:
        r["checklist"] = safe_json_loads(r.pop("checklist_json", None), [])
    return {"tasks": rows}


@router.post("/projects/{project_ref}/tasks", status_code=201)
async def api_add_task(project_ref: str, body: TaskIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    if not body.title.strip():
        raise ApiError(400, "VALIDATION_ERROR", "Task title must be non-empty.")
    if body.owner not in {"human", "ai", "joint"}:
        raise ApiError(400, "VALIDATION_ERROR", f"Invalid owner {body.owner!r}; expected human, ai, or joint.")
    if body.status not in {"pending", "in_progress", "blocked", "done"}:
        raise ApiError(400, "VALIDATION_ERROR", f"Invalid status {body.status!r}.")
    if body.phase and body.phase not in STAGES:
        raise ApiError(400, "VALIDATION_ERROR", f"Invalid phase {body.phase!r}.")
    use_phase = body.phase if body.phase else str(proj.get("current_phase") or "init")
    tid = str(uuid.uuid4())
    now = _now()
    await conn.execute(
        """
        INSERT INTO human_ai_tasks (id, project_id, title, description, owner, phase, category, status, checklist_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (tid, proj["id"], body.title.strip(), body.description, body.owner, use_phase, body.category, body.status, json.dumps(body.checklist), now),
    )
    await touch_project_updated_at(conn, proj["id"], commit=False)
    await conn.commit()
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="task_created", project_id=proj["id"], detail={"task_id": tid})
    return {
        "id": tid,
        "title": body.title.strip(),
        "description": body.description,
        "owner": body.owner,
        "phase": use_phase,
        "category": body.category,
        "status": body.status,
        "checklist": body.checklist,
    }


@router.patch("/tasks/{task_id}")
async def api_update_task(task_id: str, body: TaskPatchIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    cur = await conn.execute("SELECT * FROM human_ai_tasks WHERE id = ?", (task_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise ApiError(404, "NOT_FOUND", f"Task not found: {task_id!r}")
    existing = dict(row)
    new_title = body.title.strip() if body.title is not None else str(existing["title"])
    new_desc = body.description if body.description is not None else str(existing["description"])
    new_owner = body.owner if body.owner is not None else str(existing["owner"])
    new_phase = body.phase if body.phase is not None else str(existing["phase"])
    new_cat = body.category if body.category is not None else str(existing["category"])
    new_status = body.status if body.status is not None else str(existing["status"])
    new_checklist = body.checklist if body.checklist is not None else safe_json_loads(existing.get("checklist_json"), [])
    if not new_title:
        raise ApiError(400, "VALIDATION_ERROR", "Task title must be non-empty.")
    if new_owner not in {"human", "ai", "joint"}:
        raise ApiError(400, "VALIDATION_ERROR", f"Invalid owner {new_owner!r}.")
    if new_status not in {"pending", "in_progress", "blocked", "done"}:
        raise ApiError(400, "VALIDATION_ERROR", f"Invalid status {new_status!r}.")
    if new_phase not in STAGES:
        raise ApiError(400, "VALIDATION_ERROR", f"Invalid phase {new_phase!r}.")
    now = _now()
    await conn.execute(
        """
        UPDATE human_ai_tasks
        SET title = ?, description = ?, owner = ?, phase = ?, category = ?, status = ?, checklist_json = ?, updated_at = ?
        WHERE id = ?
        """,
        (new_title, new_desc, new_owner, new_phase, new_cat, new_status, json.dumps(new_checklist), now, task_id),
    )
    pid = str(existing["project_id"])
    await touch_project_updated_at(conn, pid, commit=False)
    await conn.commit()
    await sync_project_contracts(conn, project_id=pid, data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="task_updated", project_id=pid, detail={"task_id": task_id, "status": new_status})
    return {
        "id": task_id,
        "title": new_title,
        "description": new_desc,
        "owner": new_owner,
        "phase": new_phase,
        "category": new_cat,
        "status": new_status,
        "checklist": new_checklist,
    }


@router.delete("/tasks/{task_id}")
async def api_delete_task(task_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    cur = await conn.execute("SELECT project_id FROM human_ai_tasks WHERE id = ?", (task_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise ApiError(404, "NOT_FOUND", f"Task not found: {task_id!r}")
    project_id = str(row["project_id"])
    await conn.execute("DELETE FROM human_ai_tasks WHERE id = ?", (task_id,))
    await touch_project_updated_at(conn, project_id, commit=False)
    await conn.commit()
    await sync_project_contracts(conn, project_id=project_id, data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="task_deleted", project_id=project_id, detail={"task_id": task_id})
    return {"deleted": task_id}


@router.post("/projects/{project_ref}/pivots", status_code=201)
async def api_propose_pivot(project_ref: str, body: PivotIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    try:
        rev = await propose_study_pivot(
            conn,
            project_id=proj["id"],
            revision_type=body.revision_type,
            impact_class=body.impact_class,
            title=body.title,
            rationale=body.rationale,
            options=body.options,
            prior_git_commit=get_head_commit(Path(proj["root_path"])),
        )
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="pivot_proposed", project_id=proj["id"], detail={"revision_id": rev["id"]})
    return {"revision": rev}


@router.post("/projects/{project_ref}/pivots/{revision_id}/decide")
async def api_decide_pivot(project_ref: str, revision_id: str, body: PivotDecisionIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await decide_study_pivot(
            conn,
            project_id=proj["id"],
            revision_id=revision_id,
            decision=body.decision,
            chosen_option=body.chosen_option,
            actor=body.actor,
            project_root=Path(proj["root_path"]),
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    att = request.app.state.studio_ctx.attestation
    sig = att.sign(res)
    now = _now()
    await conn.execute(
        """
        INSERT INTO attestations (id, project_id, action_type, subject_id, actor, payload_json, signature_hmac, key_fp, created_at)
        VALUES (?, ?, 'pivot_decision', ?, ?, ?, ?, ?, ?)
        """,
        (str(uuid.uuid4()), proj["id"], revision_id, body.actor, json.dumps(res), sig, att.key_fingerprint, now),
    )
    await touch_project_updated_at(conn, proj["id"], commit=False)
    await conn.commit()
    await append_decision_log(
        Path(proj["root_path"]),
        f"Pivot `{res.get('title')}` ({res.get('impact_class')}) **{body.decision}** by `{body.actor}` "
        f"(reopened: {', '.join(res.get('reopened_gates') or []) or 'none'}).",
    )
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    _publish_studio_changed(request, kind="pivot_decided", project_id=proj["id"], detail={"revision_id": revision_id, "decision": body.decision})
    return {"revision": res, "signature_hmac": sig}


@router.post("/projects/{project_ref}/batches", status_code=201)
async def api_log_batch(project_ref: str, body: BatchQcIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    b = await log_collection_batch_qc(
        conn,
        project_id=proj["id"],
        batch_label=body.batch_label,
        record_count=body.record_count,
        metrics=body.metrics,
        anomalies=body.anomalies,
        advice_markdown=body.advice_markdown,
        dataset_id=body.dataset_id,
    )
    await touch_project_updated_at(conn, proj["id"], commit=True)
    _publish_studio_changed(request, kind="batch_logged", project_id=proj["id"])
    return {"batch": b}


@router.patch("/machines/{machine_id}/clearance")
async def api_update_machine_clearance(machine_id: str, body: MachineClearanceIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    cur = await conn.execute("SELECT id, slug FROM machines WHERE id = ? OR slug = ?", (machine_id, machine_id))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise ApiError(404, "NOT_FOUND", f"Machine not found: {machine_id!r}")
    await conn.execute(
        "UPDATE machines SET clearance_tier = ?, updated_at = ? WHERE id = ?",
        (body.clearance_tier, _now(), row["id"]),
    )
    await conn.commit()
    return {"id": row["id"], "slug": row["slug"], "clearance_tier": body.clearance_tier}


@router.get("/projects/{project_ref}/runs")
async def api_list_project_runs(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "SELECT * FROM analysis_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 100",
        (proj["id"],),
    )
    runs: list[dict[str, Any]] = []
    for r in await cur.fetchall():
        d = dict(r)
        try:
            d["params"] = json.loads(d.pop("params_json") or "{}")
        except Exception:
            d["params"] = {}
        try:
            d["metrics"] = json.loads(d.pop("metrics_json") or "{}")
        except Exception:
            d["metrics"] = {}
        runs.append(d)
    await cur.close()
    if not runs:
        # Back-compat fallback from provenance_snapshots
        cur2 = await conn.execute(
            "SELECT * FROM provenance_snapshots WHERE project_id = ? AND trigger LIKE 'analysis_run:%' ORDER BY created_at DESC LIMIT 50",
            (proj["id"],),
        )
        for r in await cur2.fetchall():
            meta = {}
            try:
                meta = json.loads(r["note"] or "{}")
            except Exception:
                pass
            runs.append(
                {
                    "id": r["id"],
                    "run_label": str(r["trigger"]).split(":", 1)[-1],
                    "script_path": meta.get("script_path", ""),
                    "metrics": meta.get("metrics", {}),
                    "git_commit_sha": r["git_commit_sha"],
                    "dataset_sha256": meta.get("dataset_sha256", ""),
                    "created_at": r["created_at"],
                    "status": "completed",
                }
            )
        await cur2.close()
    return {"runs": runs}


@router.get("/projects/{project_ref}/figures")
async def api_list_project_figures(project_ref: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    cur = await conn.execute(
        "SELECT * FROM figures WHERE project_id = ? ORDER BY created_at DESC LIMIT 200",
        (proj["id"],),
    )
    figs: list[dict[str, Any]] = []
    for r in await cur.fetchall():
        d = dict(r)
        try:
            d["source_data"] = json.loads(d.get("source_data") or "[]")
        except Exception:
            d["source_data"] = []
        figs.append(d)
    await cur.close()
    if not figs:
        manifest_path = Path(proj["root_path"]) / "figures" / "figures_manifest.json"
        if manifest_path.is_file():
            try:
                raw = json.loads(manifest_path.read_text(encoding="utf-8"))
                figs = raw.get("figures", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
            except Exception:
                pass
    return {"figures": figs}


@router.get("/fs/browse")
async def api_browse_local_fs(
    request: Request,
    path: str | None = None,
    show_hidden: bool = False,
) -> dict[str, Any]:
    try:
        return browse_local_fs(
            path,
            show_hidden=show_hidden,
            data_dir=request.app.state.studio_ctx.data_dir,
        )
    except PermissionError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except NotADirectoryError as exc:
        raise ApiError(400, "NOT_A_DIRECTORY", str(exc))
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not read the selected directory.")


@router.get("/datasets")
async def api_list_datasets(request: Request, project_id: str | None = None) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        pid = (await get_project(conn, project_id))["id"] if project_id else None
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    items = await list_datasets(conn, project_id=pid, allow_raw_rows=True)
    return {"datasets": items}


@router.post("/datasets/upload", status_code=201)
async def api_upload_dataset(
    request: Request,
    file: UploadFile = File(...),
    name: str = Form(""),
    project_id: str = Form(""),
    privacy_tier: str = Form("deidentified"),
    phi_basis: str = Form(""),
    phi_note: str = Form(""),
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        pid = (await get_project(conn, project_id))["id"] if project_id else None
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    phi_att = {"basis": phi_basis, "note": phi_note} if phi_basis else None
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename or "upload.bin").suffix) as tmp:
            tmp_path = Path(tmp.name)
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                tmp.write(chunk)
        ds = await ingest_uploaded_dataset(
            conn,
            data_dir=request.app.state.studio_ctx.data_dir,
            attestation=request.app.state.studio_ctx.attestation,
            project_id=pid,
            name=name or (file.filename or "dataset"),
            filename=file.filename or "dataset.bin",
            temp_file_path=tmp_path,
            privacy_tier=privacy_tier,
            phi_attestation=phi_att,
            ingested_by="human",
        )
        tmp_path = None
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    except PermissionError:
        raise ApiError(403, "PATH_DENIED", "The uploaded archive contains disallowed paths or cannot be written.")
    except zipfile.BadZipFile:
        raise ApiError(400, "INVALID_ARCHIVE", "The uploaded ZIP archive is invalid or corrupted.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not save the uploaded dataset to disk.")
    finally:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
    if pid:
        await touch_project_updated_at(conn, pid, commit=True)
        await sync_project_contracts(conn, project_id=pid, data_dir=request.app.state.studio_ctx.data_dir)
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            tier = str(ds.get("privacy_tier") or "public").replace("-", "_")
            if tier not in {"public", "deidentified", "restricted_phi"}:
                tier = "deidentified"
            await tel.record_event("dataset_registered", {"source": "upload", "tier": tier})
    return {"dataset": ds}


@router.post("/datasets/link", status_code=201)
async def api_link_dataset(body: LinkDatasetIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        pid = (await get_project(conn, body.project_id))["id"] if body.project_id else None
        ds = await link_local_dataset(
            conn,
            attestation=request.app.state.studio_ctx.attestation,
            project_id=pid,
            name=body.name,
            local_path=Path(body.local_path),
            privacy_tier=body.privacy_tier,
            phi_attestation=body.phi_attestation,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PermissionError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except (FileNotFoundError, ValueError) as exc:
        raise ApiError(400, "DATASET_ERROR", str(exc))
    if pid:
        await touch_project_updated_at(conn, pid, commit=True)
        await sync_project_contracts(conn, project_id=pid, data_dir=request.app.state.studio_ctx.data_dir)
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            tier = str(ds.get("privacy_tier") or "public").replace("-", "_")
            if tier not in {"public", "deidentified", "restricted_phi"}:
                tier = "deidentified"
            await tel.record_event("dataset_registered", {"source": "local_link", "tier": tier})
    return {"dataset": ds}


@router.post("/datasets/ingest-local", status_code=201)
async def api_ingest_local_dataset(body: IngestLocalDatasetIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        pid = (await get_project(conn, body.project_id))["id"] if body.project_id else None
        target = Path(body.local_path)
        ds_name = body.name.strip() or target.name or "dataset"
        if body.mode == "copy":
            ds = await copy_local_dataset(
                conn,
                data_dir=request.app.state.studio_ctx.data_dir,
                attestation=request.app.state.studio_ctx.attestation,
                project_id=pid,
                name=ds_name,
                local_path=target,
                privacy_tier=body.privacy_tier,
                phi_attestation=body.phi_attestation,
            )
        else:
            ds = await link_local_dataset(
                conn,
                attestation=request.app.state.studio_ctx.attestation,
                project_id=pid,
                name=ds_name,
                local_path=target,
                privacy_tier=body.privacy_tier,
                phi_attestation=body.phi_attestation,
            )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except PermissionError as exc:
        raise ApiError(403, "PATH_DENIED", str(exc))
    except (FileNotFoundError, ValueError) as exc:
        raise ApiError(400, "DATASET_ERROR", str(exc))
    if pid:
        await touch_project_updated_at(conn, pid, commit=True)
        await sync_project_contracts(conn, project_id=pid, data_dir=request.app.state.studio_ctx.data_dir)
    return {"dataset": ds}


@router.post("/datasets/discover")
async def api_discover_datasets(body: DiscoverDatasetsIn) -> dict[str, Any]:
    return await discover_datasets(body.query.strip(), limit_per_source=body.limit_per_source)


@router.post("/datasets/mine-literature")
async def api_mine_literature_datasets(body: MineLiteratureDatasetsIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    saved_papers: list[dict[str, Any]] = []
    if body.project_id and body.include_saved_papers:
        try:
            proj = await get_project(conn, body.project_id)
            saved_papers = await list_project_papers(conn, proj["id"])
        except KeyError as exc:
            raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    if not body.query.strip() and not saved_papers:
        return {
            "topic": "",
            "queries_run": [],
            "papers_analyzed": 0,
            "saved_papers_scanned": 0,
            "papers_with_datasets": 0,
            "datasets": [],
            "errors": [],
        }
    return await mine_literature_datasets(
        body.query.strip(),
        saved_papers=saved_papers,
        limit_per_source=body.limit_per_source,
    )


@router.post("/datasets/{dataset_id}/pilot")
async def api_pilot_dataset(dataset_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        ds = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    target = Path(ds["local_path"])
    tabular = find_tabular_file_for_pilot(target)
    if tabular is None:
        raise ApiError(
            400,
            "NO_TABULAR_FILE",
            "No CSV, TSV, or DATA file found in this dataset for pilot feasibility grading.",
        )
    col_tags = ds.get("column_tags") or {}
    safe_cols = {c for c, t in col_tags.items() if t == "safe"}
    dismissed = {
        str(f.get("finding_hash"))
        for f in (ds.get("phi_findings") or [])
        if f.get("disposition") in {"dismissed_fp", "remediated"} and f.get("finding_hash")
    }
    try:
        report = await asyncio.to_thread(
            grade_csv_pilot,
            tabular,
            ignored_columns=safe_cols,
            dismissed_hashes=dismissed,
        )
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except PermissionError:
        raise ApiError(403, "PATH_DENIED", "Permission denied while reading the dataset file.")
    except (UnicodeDecodeError, csv.Error, zipfile.BadZipFile):
        raise ApiError(400, "INVALID_DATA_FILE", "Could not parse the tabular dataset file. Verify its encoding and format.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not read the dataset file from disk.")
    tel = getattr(request.app.state, "telemetry", None)
    if tel is not None:
        with suppress(Exception):
            await tel.record_event("feature_used", {"feature": "pilot_run"})
    return {"dataset_id": dataset_id, "report": report}


@router.patch("/datasets/{dataset_id}")
async def api_update_dataset(dataset_id: str, body: DatasetPatchIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        ds = await update_dataset(
            conn,
            dataset_id=dataset_id,
            name=body.name,
            privacy_tier=body.privacy_tier,
            phi_attestation=body.phi_attestation,
            column_tags=body.column_tags,
            rationale=body.rationale,
            attestation=request.app.state.studio_ctx.attestation,
            actor="human",
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    for lnk in ds.get("projects", []):
        await sync_project_contracts(
            conn,
            project_id=str(lnk["project_id"]),
            data_dir=request.app.state.studio_ctx.data_dir,
        )
    _publish_studio_changed(request, kind="phi_finding_decided", detail={"dataset_id": dataset_id})
    return {"dataset": ds}


@router.delete("/datasets/{dataset_id}")
async def api_delete_dataset(dataset_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        res = await unregister_dataset(conn, dataset_id=dataset_id)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    for pid in res.get("unlinked_project_ids", []):
        await sync_project_contracts(
            conn,
            project_id=str(pid),
            data_dir=request.app.state.studio_ctx.data_dir,
        )
    return res


@router.post("/datasets/{dataset_id}/rescan")
async def api_rescan_dataset(dataset_id: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        ds = await rescan_dataset_phi(conn, dataset_id=dataset_id)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except FileNotFoundError as exc:
        raise ApiError(404, "NOT_FOUND", str(exc))
    except PermissionError:
        raise ApiError(403, "PATH_DENIED", "Permission denied while scanning the dataset directory.")
    except OSError:
        raise ApiError(500, "IO_ERROR", "Could not scan the dataset directory on disk.")
    return {"dataset": ds}


@router.post("/datasets/{dataset_id}/phi-findings/{finding_hash}/decide")
async def api_decide_phi_finding(
    dataset_id: str,
    finding_hash: str,
    body: PhiFindingDecisionIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        ds = await decide_dataset_phi_finding(
            conn,
            dataset_id=dataset_id,
            finding_hash=finding_hash,
            decision=body.decision,
            note=body.note,
            column=body.column,
            escalate_dataset=body.escalate_dataset,
            decided_by="human",
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    except ValueError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc))
    for lnk in ds.get("projects", []):
        await sync_project_contracts(
            conn,
            project_id=str(lnk["project_id"]),
            data_dir=request.app.state.studio_ctx.data_dir,
        )
    _publish_studio_changed(request, kind="phi_finding_decided", detail={"dataset_id": dataset_id})
    return {"dataset": ds}


@router.post("/datasets/{dataset_id}/projects", status_code=201)
async def api_attach_dataset_project(
    dataset_id: str,
    body: AttachDatasetProjectIn,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, body.project_id)
        await attach_dataset_to_project(
            conn,
            project_id=proj["id"],
            dataset_id=dataset_id,
            role=body.role,
        )
        ds = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    return {"dataset": ds}


@router.delete("/datasets/{dataset_id}/projects/{project_ref}")
async def api_detach_dataset_project(
    dataset_id: str,
    project_ref: str,
    request: Request,
) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
        res = await detach_dataset_from_project(conn, project_id=proj["id"], dataset_id=dataset_id)
        ds = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    await touch_project_updated_at(conn, proj["id"], commit=True)
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=request.app.state.studio_ctx.data_dir)
    return {**res, "dataset": ds}


@router.post("/datasets/{dataset_id}/move")
async def api_move_dataset(dataset_id: str, body: MoveDatasetIn, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        from_pid = (await get_project(conn, body.from_project_id))["id"] if body.from_project_id else None
        to_pid = (await get_project(conn, body.to_project_id))["id"]
        res = await move_dataset_between_projects(
            conn,
            dataset_id=dataset_id,
            from_project_id=from_pid,
            to_project_id=to_pid,
        )
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))
    if from_pid:
        await touch_project_updated_at(conn, from_pid, commit=False)
    await touch_project_updated_at(conn, to_pid, commit=True)
    if from_pid:
        await sync_project_contracts(conn, project_id=from_pid, data_dir=request.app.state.studio_ctx.data_dir)
    await sync_project_contracts(conn, project_id=to_pid, data_dir=request.app.state.studio_ctx.data_dir)
    return res


_GATE_BRIEF_PATTERNS: dict[str, re.Pattern[str]] = {
    "gate_1_direction": re.compile(r"gate_?1|lit|gap|hypo|direction", re.I),
    "gate_2_data_prereg": re.compile(r"gate_?2|data|pilot|prereg|feasib", re.I),
    "gate_3_analysis_lock": re.compile(r"gate_?3|analy|result|metric|ablat", re.I),
    "gate_4_journal": re.compile(r"gate_?4|journal|venue|target", re.I),
    "gate_5_presubmission": re.compile(r"gate_?5|review|submi|manuscript|rebuttal", re.I),
}
_BRIEF_EXTS = {".html", ".htm", ".md"}
_IMAGE_EXTS = {".png", ".svg", ".jpg", ".jpeg", ".webp"}
_SKIP_EXTS = {".aux", ".bbl", ".blg", ".log", ".out", ".fls", ".fdb_latexmk", ".toc", ".lof", ".lot"}


def _brief_kind(ext: str) -> str:
    e = ext.lower()
    if e in {".html", ".htm"}:
        return "html"
    if e == ".md":
        return "markdown"
    if e == ".json":
        return "json"
    if e in {".csv", ".tsv"}:
        return "csv"
    if e in _IMAGE_EXTS:
        return "image"
    return "text"


def _safe_load_json(path: Path) -> Any | None:
    try:
        if not path.is_file() or path.stat().st_size > 2_000_000:
            return None
        return json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except Exception:
        return None


@router.get("/projects/{project_ref}/gate-packet/{gate_key}")
async def api_get_gate_packet(project_ref: str, gate_key: str, request: Request) -> dict[str, Any]:
    conn = request.app.state.db_conn
    try:
        proj = await get_project(conn, project_ref)
    except KeyError as exc:
        raise ApiError(404, "NOT_FOUND", clean_key_error(exc))

    valid_keys = {g["gate_key"] for g in GATES}
    if gate_key not in valid_keys:
        raise ApiError(400, "VALIDATION_ERROR", f"Unknown gate_key: {gate_key!r}")

    gates = await get_gates(conn, proj["id"])
    gate = next((g for g in gates if g["gate_key"] == gate_key), None)
    if gate is None:
        raise ApiError(404, "NOT_FOUND", f"Gate {gate_key!r} not found")

    root = Path(proj["root_path"])
    slug = proj["slug"]

    # 1. Brief candidates (explicit attached brief_path first, then auto-discovered briefs/)
    brief_candidates: list[dict[str, Any]] = []
    seen_briefs: set[str] = set()
    attached_path = str(gate.get("brief_path") or "").strip().lstrip("/")
    if attached_path:
        try:
            abs_b = resolve_within_root(root, attached_path)
            if abs_b.is_file() and abs_b.suffix.lower() in _BRIEF_EXTS:
                rel_b = abs_b.relative_to(root.resolve()).as_posix()
                seen_briefs.add(rel_b)
                brief_candidates.append(
                    {
                        "path": rel_b,
                        "name": abs_b.name,
                        "kind": _brief_kind(abs_b.suffix),
                        "size": abs_b.stat().st_size,
                        "source": "attached",
                    }
                )
        except PathAccessError:
            pass

    briefs_dir = root / "briefs"
    if briefs_dir.is_dir():
        pat = _GATE_BRIEF_PATTERNS.get(gate_key)
        discovered: list[tuple[int, str, dict[str, Any]]] = []
        for p in sorted(briefs_dir.iterdir()):
            if not p.is_file() or p.name.startswith(".") or p.suffix.lower() not in _BRIEF_EXTS:
                continue
            rel = p.relative_to(root).as_posix()
            if rel in seen_briefs:
                continue
            rank = 0 if (pat and pat.search(p.stem)) else 1
            discovered.append(
                (
                    rank,
                    rel.lower(),
                    {
                        "path": rel,
                        "name": p.name,
                        "kind": _brief_kind(p.suffix),
                        "size": p.stat().st_size,
                        "source": "auto",
                    },
                )
            )
        discovered.sort(key=lambda t: (t[0], t[1]))
        brief_candidates.extend(t[2] for t in discovered)

    # 2. Required artifacts existence & listing
    artifacts: list[dict[str, Any]] = []
    for entry in gate.get("required_artifacts") or []:
        raw_entry = str(entry).strip().lstrip("/")
        if not raw_entry:
            continue
        is_dir_entry = raw_entry.endswith("/")
        try:
            abs_p = resolve_within_root(root, raw_entry.rstrip("/"))
        except PathAccessError:
            artifacts.append(
                {"path": raw_entry, "name": raw_entry, "exists": False, "size": 0, "kind": "folder" if is_dir_entry else "text"}
            )
            continue

        if is_dir_entry:
            found_files: list[Path] = []
            if abs_p.is_dir():
                for child in sorted(abs_p.rglob("*")):
                    if (
                        child.is_file()
                        and not any(part.startswith(".") for part in child.relative_to(abs_p).parts)
                        and child.suffix.lower() not in _SKIP_EXTS
                    ):
                        found_files.append(child)
                        if len(found_files) >= 15:
                            break
            if found_files:
                for child in found_files:
                    rel_c = child.relative_to(root.resolve()).as_posix()
                    artifacts.append(
                        {
                            "path": rel_c,
                            "name": child.name,
                            "exists": True,
                            "size": child.stat().st_size,
                            "kind": _brief_kind(child.suffix),
                        }
                    )
            else:
                artifacts.append(
                    {"path": raw_entry, "name": raw_entry, "exists": False, "size": 0, "kind": "folder"}
                )
        else:
            exists = abs_p.is_file()
            artifacts.append(
                {
                    "path": raw_entry,
                    "name": Path(raw_entry).name,
                    "exists": exists,
                    "size": abs_p.stat().st_size if exists else 0,
                    "kind": _brief_kind(Path(raw_entry).suffix),
                }
            )

    # 3. Figures gallery
    figures: list[dict[str, Any]] = []
    fig_dir = root / "figures"
    if fig_dir.is_dir():
        for p in sorted(fig_dir.iterdir()):
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in _IMAGE_EXTS:
                rel = p.relative_to(root).as_posix()
                figures.append(
                    {
                        "path": rel,
                        "name": p.name,
                        "size": p.stat().st_size,
                        "raw_url": f"/api/v1/studio/projects/{slug}/file-raw?path={quote(rel, safe='')}",
                    }
                )
                if len(figures) >= 24:
                    break

    # 4. Live gate-specific snapshot
    snapshot: dict[str, Any] = {}
    if gate_key == "gate_1_direction":
        cur = await conn.execute(
            """
            SELECT pp.purpose, p.year
            FROM project_papers pp
            JOIN papers p ON p.id = pp.paper_id
            WHERE pp.project_id = ?
            """,
            (proj["id"],),
        )
        rows = await cur.fetchall()
        await cur.close()
        by_purpose: dict[str, int] = {}
        by_year: dict[int, int] = {}
        for r in rows:
            purpose = str(r["purpose"] or "background")
            by_purpose[purpose] = by_purpose.get(purpose, 0) + 1
            if r["year"] is not None:
                try:
                    yr = int(r["year"])
                    by_year[yr] = by_year.get(yr, 0) + 1
                except (TypeError, ValueError):
                    pass
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM paywall_queue WHERE project_id = ? AND status IN ('queued', 'opened')",
            (proj["id"],),
        )
        pw_row = await cur.fetchone()
        await cur.close()
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM comments WHERE project_id = ? AND status = 'open'",
            (proj["id"],),
        )
        cm_row = await cur.fetchone()
        await cur.close()
        snapshot = {
            "papers_total": len(rows),
            "papers_by_purpose": by_purpose,
            "papers_by_year": [{"year": y, "count": by_year[y]} for y in sorted(by_year)],
            "paywall_open_count": int(pw_row["cnt"]) if pw_row else 0,
            "open_comments": int(cm_row["cnt"]) if cm_row else 0,
        }
    elif gate_key == "gate_2_data_prereg":
        cur = await conn.execute(
            """
            SELECT d.id, d.name, d.privacy_tier, d.size_bytes, d.file_count
            FROM project_datasets pd
            JOIN datasets d ON d.id = pd.dataset_id
            WHERE pd.project_id = ?
            ORDER BY d.created_at DESC
            """,
            (proj["id"],),
        )
        ds_rows = [dict(r) for r in await cur.fetchall()]
        await cur.close()
        pilot_report = _safe_load_json(root / "protocol" / "pilot_report_card.json")
        snapshot = {
            "datasets_total": len(ds_rows),
            "datasets": ds_rows,
            "pilot_report": pilot_report if isinstance(pilot_report, dict) else None,
        }
    elif gate_key == "gate_3_analysis_lock":
        metrics = _safe_load_json(root / "results" / "metrics.json")
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM collection_batches WHERE project_id = ?",
            (proj["id"],),
        )
        b_row = await cur.fetchone()
        await cur.close()
        snapshot = {
            "figures_count": len(figures),
            "metrics_preview": metrics if isinstance(metrics, dict) else None,
            "commits_count": len(list_git_commits(root, limit=50)),
            "batches_count": int(b_row["cnt"]) if b_row else 0,
        }
    elif gate_key == "gate_4_journal":
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM template_queue WHERE project_id = ? AND status = 'queued'",
            (proj["id"],),
        )
        t_row = await cur.fetchone()
        await cur.close()
        snapshot = {
            "target_journal": str(proj.get("target_journal_id") or ""),
            "reporting_standard": str(proj.get("reporting_standard") or ""),
            "open_templates_count": int(t_row["cnt"]) if t_row else 0,
            "journal_selection_exists": (root / "protocol" / "journal_selection.yaml").is_file(),
        }
    elif gate_key == "gate_5_presubmission":
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM review_packets WHERE project_id = ?",
            (proj["id"],),
        )
        rp_row = await cur.fetchone()
        await cur.close()
        cur = await conn.execute(
            """
            SELECT reviewer_role, verdict, summary, created_at
            FROM review_reports
            WHERE project_id = ?
            ORDER BY created_at DESC
            """,
            (proj["id"],),
        )
        verdicts = [dict(r) for r in await cur.fetchall()]
        await cur.close()
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM comments WHERE project_id = ? AND status = 'open'",
            (proj["id"],),
        )
        cm_row = await cur.fetchone()
        await cur.close()
        sub_dir = root / "submission"
        bundles_count = (
            sum(1 for p in sub_dir.iterdir() if p.is_file() and p.suffix.lower() == ".zip")
            if sub_dir.is_dir()
            else 0
        )
        snapshot = {
            "review_packets_count": int(rp_row["cnt"]) if rp_row else 0,
            "review_verdicts": verdicts,
            "open_comments": int(cm_row["cnt"]) if cm_row else 0,
            "bundles_count": bundles_count,
        }

    return {
        "gate": gate,
        "brief_candidates": brief_candidates,
        "artifacts": artifacts,
        "figures": figures,
        "snapshot": snapshot,
    }
