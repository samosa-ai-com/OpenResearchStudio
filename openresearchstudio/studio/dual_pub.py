"""Dual-Format AI Publication Compiler & Live Cross-Harness `.ors/` State Graph.

One deterministic compiler (`dual_pub.py`), two projections:
1. Live workspace projection (`.ors/` inside each project, gitignored & excluded from provenance hashes):
   - `.ors/manifest.json` (`<= 6,500 chars` / `< 1,700 tokens`, instant harness resume)
   - `.ors/claims_index.json` (auto-seeded from inline markers + `numeric_links.json` + optional `protocol/claims.yaml`)
   - `.ors/repro_recipe.json` (acyclic DAG from `analysis_runs`/`runs_manifest.json` + `figures_manifest.json`)
2. Publishable release projection (`ai_publication/` + `ro-crate-metadata.json` + `CITATION.cff` inside submission ZIP):
   - Strips `live_continuity`, host paths, open comments, secrets, and `restricted-phi` rows
   - Emits 0-real-row schema stubs under `ai_publication/schemas/` for `restricted-phi` tabular datasets
   - Signs `SHA256SUMS.txt` with optional lab Ed25519 keypair (`ReleaseSigningService`)
"""

from __future__ import annotations

import base64
import csv
import io
import json
import re
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite
import yaml
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from openresearchstudio.config import enforce_private_file_mode
from openresearchstudio.studio.path_security import atomic_write_text, slugify
from openresearchstudio.studio.provenance import sha256_bytes, sha256_file

MANIFEST_MAX_CHARS = 6500

_HTML_NUM_RE = re.compile(
    r"<!--\s*ors-num:\s*([^:>\s]+)::([^\s:>]+)(?::([^\s>]+))?\s*-->\s*([+-]?\d+(?:\.\d+)?)\s*<!--\s*/ors-num\s*-->"
)
_LATEX_COMMENT_NUM_RE = re.compile(
    r"%\s*ors-num:\s*([^:\s]+)::([^\s:]+)(?::([^\s]+))?\s*->\s*([+-]?\d+(?:\.\d+)?)"
)
_LATEX_MACRO_NUM_RE = re.compile(
    r"\\orsnum\{([^:}\s]+)::([^\s:}]+)(?::([^\s}]+))?\}\{([+-]?\d+(?:\.\d+)?)\}"
)

_WORKSTATION_PATH_RE = re.compile(r"(?:/home/[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/|C:\\Users\\[A-Za-z0-9._-]+\\)")


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def estimate_tokens(text: str) -> int:
    """Dependency-free conservative token estimate (~4 chars/token)."""
    return max(1, (len(text) + 3) // 4) if text else 0


def _sanitize_text_for_release(val: str) -> str:
    return _WORKSTATION_PATH_RE.sub("<LOCAL_PATH>/", val)


class ReleaseSigningService:
    """Lab Ed25519 signing service for externally verifiable dual-publication bundles."""

    def __init__(self, private_key: Ed25519PrivateKey) -> None:
        self._priv = private_key
        self._pub = private_key.public_key()
        self.public_pem = self._pub.public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        self.key_fingerprint = sha256_bytes(self.public_pem)[:16]

    @classmethod
    def from_data_dir(cls, data_dir: Path) -> ReleaseSigningService:
        data_dir.mkdir(parents=True, exist_ok=True)
        priv_path = data_dir / "release_signing.key"
        pub_path = data_dir / "release_signing.pub"
        if priv_path.exists():
            raw = priv_path.read_bytes()
            priv = serialization.load_pem_private_key(raw, password=None)
            if not isinstance(priv, Ed25519PrivateKey):
                raise ValueError("release_signing.key is not an Ed25519 private key.")
            svc = cls(priv)
            if not pub_path.exists():
                pub_path.write_bytes(svc.public_pem)
            return svc
        priv = Ed25519PrivateKey.generate()
        priv_pem = priv.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        priv_path.write_bytes(priv_pem)
        enforce_private_file_mode(priv_path)
        svc = cls(priv)
        pub_path.write_bytes(svc.public_pem)
        return svc

    def sign_bytes(self, data: bytes) -> str:
        return base64.b64encode(self._priv.sign(data)).decode("ascii")


def verify_release_bundle(zip_path: Path) -> dict[str, Any]:
    """Verify per-file `SHA256SUMS.txt` and optional Ed25519 `SHA256SUMS.txt.sig` in a bundle ZIP."""
    if not zip_path.is_file():
        return {"ok": False, "error": f"Bundle not found: {zip_path}", "checked_files": 0}
    mismatches: list[str] = []
    missing: list[str] = []
    checked = 0
    sig_verified: bool | None = None
    key_fp: str | None = None
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        if "SHA256SUMS.txt" not in names:
            return {"ok": False, "error": "Bundle is missing SHA256SUMS.txt", "checked_files": 0}
        sums_bytes = zf.read("SHA256SUMS.txt")
        for line in sums_bytes.decode("utf-8", errors="replace").splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            parts = stripped.split(None, 1)
            if len(parts) != 2:
                continue
            expected_hex, rel = parts[0].strip().lower(), parts[1].strip()
            if rel not in names:
                missing.append(rel)
                continue
            actual_hex = sha256_bytes(zf.read(rel)).lower()
            checked += 1
            if actual_hex != expected_hex:
                mismatches.append(rel)
        if "SHA256SUMS.txt.sig" in names and "ORS_SIGNING_KEY.pub" in names:
            pub_pem = zf.read("ORS_SIGNING_KEY.pub")
            key_fp = sha256_bytes(pub_pem)[:16]
            sig_raw = base64.b64decode(zf.read("SHA256SUMS.txt.sig").decode("ascii").strip())
            pub_key = serialization.load_pem_public_key(pub_pem)
            if isinstance(pub_key, Ed25519PublicKey):
                try:
                    pub_key.verify(sig_raw, sums_bytes)
                    sig_verified = True
                except InvalidSignature:
                    sig_verified = False
            else:
                sig_verified = False
    ok = not mismatches and not missing and (sig_verified is not False)
    return {
        "ok": ok,
        "checked_files": checked,
        "mismatches": mismatches,
        "missing": missing,
        "signature_verified": sig_verified,
        "signing_key_fingerprint": key_fp,
    }


def _read_project_yaml(root: Path) -> dict[str, Any]:
    py = root / "project.yaml"
    if not py.is_file():
        return {}
    try:
        loaded = yaml.safe_load(py.read_text(encoding="utf-8", errors="ignore"))
        return loaded if isinstance(loaded, dict) else {}
    except Exception:
        return {}


def extract_claims_index(project_root: Path) -> list[dict[str, Any]]:
    """Auto-seed deterministic claims from inline manuscript markers, `numeric_links.json`, and `protocol/claims.yaml`."""
    claims: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    ms_dir = project_root / "manuscript"

    # 1. Optional human/agent structured claims file outside .ors/
    for cname in ("protocol/claims.yaml", "protocol/claims.json"):
        cp = project_root / cname
        if cp.is_file():
            try:
                raw = cp.read_text(encoding="utf-8", errors="ignore")
                loaded = yaml.safe_load(raw) if cname.endswith(".yaml") else json.loads(raw)
                items = loaded if isinstance(loaded, list) else (loaded.get("claims", []) if isinstance(loaded, dict) else [])
                for idx, item in enumerate(items, start=1):
                    if not isinstance(item, dict):
                        continue
                    cid = str(item.get("id") or f"claim-{idx}")
                    seen_ids.add(cid)
                    claims.append(
                        {
                            "id": cid,
                            "origin": cname,
                            "statement": str(item.get("statement") or item.get("label") or ""),
                            "hypothesis_ref": item.get("hypothesis_ref"),
                            "source": str(item.get("source") or ""),
                            "reported": str(item.get("reported") or item.get("value") or ""),
                            "ci_95": item.get("ci_95"),
                            "p_value": item.get("p_value"),
                            "n": item.get("n"),
                            "units": item.get("units"),
                            "manuscript_anchor": item.get("manuscript_anchor"),
                            "anchor_sha256": item.get("anchor_sha256"),
                            "analysis_run_id": item.get("analysis_run_id"),
                            "dataset_id": item.get("dataset_id"),
                        }
                    )
            except Exception:
                pass

    # 2. manuscript/numeric_links.json
    nl_path = ms_dir / "numeric_links.json"
    if nl_path.is_file():
        try:
            loaded = json.loads(nl_path.read_text(encoding="utf-8", errors="ignore"))
            entries = loaded if isinstance(loaded, list) else (loaded.get("links", []) if isinstance(loaded, dict) else [])
            for idx, entry in enumerate(entries, start=1):
                if not isinstance(entry, dict):
                    continue
                if "source" in entry and "::" in str(entry.get("source", "")):
                    src = str(entry["source"])
                else:
                    src = f"{entry.get('source_file', '')}::{entry.get('field', '')}"
                rep = entry["reported_value"] if "reported_value" in entry else entry.get("reported", "")
                cid = str(entry.get("claim_id") or f"nl-{slugify(str(entry.get('label') or f'm{idx}'), fallback=f'm{idx}', max_len=28)}")
                if cid in seen_ids:
                    cid = f"{cid}-{idx}"
                seen_ids.add(cid)
                claims.append(
                    {
                        "id": cid,
                        "origin": "manuscript/numeric_links.json",
                        "statement": str(entry.get("statement") or entry.get("label") or src),
                        "hypothesis_ref": entry.get("hypothesis_ref"),
                        "source": src,
                        "reported": str(rep),
                        "format": entry.get("format"),
                        "tolerance": entry.get("tolerance"),
                        "ci_95": entry.get("ci_95"),
                        "p_value": entry.get("p_value"),
                        "manuscript_file": entry.get("manuscript_file"),
                        "manuscript_quote": entry.get("manuscript_quote"),
                        "analysis_run_id": entry.get("analysis_run_id"),
                        "dataset_id": entry.get("dataset_id"),
                    }
                )
        except Exception:
            pass

    # 3. Inline manuscript markers across manuscript/**/*.{tex,md}
    if ms_dir.exists():
        for fp in sorted(p for p in ms_dir.rglob("*") if p.is_file() and p.suffix.lower() in {".md", ".tex"} and "template" not in p.relative_to(ms_dir).parts):
            rel = fp.relative_to(project_root).as_posix()
            text = fp.read_text(encoding="utf-8", errors="ignore")
            file_sha = sha256_bytes(text.encode("utf-8"))[:16]
            for kind_name, rx in (("html", _HTML_NUM_RE), ("latex_comment", _LATEX_COMMENT_NUM_RE), ("latex_macro", _LATEX_MACRO_NUM_RE)):
                for m_idx, match in enumerate(rx.finditer(text), start=1):
                    rel_file, field_path, fmt, rep_val = match.groups()
                    cid = f"inline-{slugify(fp.stem, fallback='ms', max_len=14)}-{kind_name[:3]}-{m_idx}"
                    line_no = text[: match.start()].count("\n") + 1
                    claims.append(
                        {
                            "id": cid,
                            "origin": rel,
                            "statement": f"{rel_file}::{field_path}",
                            "source": f"{rel_file}::{field_path}",
                            "reported": rep_val,
                            "format": fmt,
                            "manuscript_file": rel,
                            "manuscript_line": line_no,
                            "anchor_sha256": file_sha,
                        }
                    )
    return claims


def build_repro_recipe(
    project_root: Path,
    *,
    runs: list[dict[str, Any]] | None = None,
    figures: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compile a deterministic, acyclic reproduction DAG (`repro_recipe.json`)."""
    loaded_runs: list[dict[str, Any]] = []
    raw_runs = list(runs or [])
    manifest_runs: list[dict[str, Any]] = []
    rm = project_root / "results" / "runs_manifest.json"
    if rm.is_file():
        try:
            raw = json.loads(rm.read_text(encoding="utf-8", errors="ignore"))
            manifest_runs = raw.get("runs", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        except Exception:
            pass
    if raw_runs:
        manifest_by_label = {
            str(m.get("run_label") or m.get("id") or ""): m for m in manifest_runs if isinstance(m, dict)
        }
        for r in raw_runs:
            item = dict(r)
            label = str(item.get("run_label") or item.get("id") or "")
            mf = manifest_by_label.get(label, {})
            if not item.get("script_sha256") and mf.get("script_sha256"):
                item["script_sha256"] = mf["script_sha256"]
            if not item.get("depends_on"):
                raw_dep = item.get("depends_on_json")
                if isinstance(raw_dep, str) and raw_dep.strip():
                    try:
                        parsed_dep = json.loads(raw_dep)
                        item["depends_on"] = parsed_dep if isinstance(parsed_dep, list) else []
                    except Exception:
                        item["depends_on"] = []
                if not item.get("depends_on") and mf.get("depends_on"):
                    item["depends_on"] = list(mf["depends_on"])
            loaded_runs.append(item)
    else:
        loaded_runs = manifest_runs

    loaded_figs: list[dict[str, Any]] = list(figures or [])
    if not loaded_figs:
        fm = project_root / "figures" / "figures_manifest.json"
        if fm.is_file():
            try:
                raw = json.loads(fm.read_text(encoding="utf-8", errors="ignore"))
                loaded_figs = raw.get("figures", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
            except Exception:
                pass

    steps: list[dict[str, Any]] = []
    for idx, r in enumerate(loaded_runs):
        script_path = str(r.get("script_path") or "").strip()
        recorded_script_sha = str(r.get("script_sha256") or "")
        live_sha = ""
        freshness = "unknown"
        if script_path:
            sp = (project_root / script_path).resolve()
            if sp.is_file() and sp.is_relative_to(project_root.resolve()):
                live_sha, _ = sha256_file(sp)
                freshness = "fresh" if (not recorded_script_sha or recorded_script_sha == live_sha) else "stale"
            else:
                freshness = "missing_script"
        params = r.get("params") if isinstance(r.get("params"), dict) else {}
        if not params and isinstance(r.get("params_json"), str):
            try:
                params = json.loads(r["params_json"])
            except Exception:
                params = {}
        steps.append(
            {
                "id": str(r.get("run_label") or r.get("id") or f"step-{idx + 1}"),
                "kind": "analysis_run",
                "script_path": script_path,
                "script_sha256": recorded_script_sha or live_sha,
                "live_script_sha256": live_sha,
                "freshness": freshness,
                "command": _sanitize_text_for_release(str(r.get("command") or "")),
                "params": params,
                "seed": r.get("seed"),
                "dataset_sha256": r.get("dataset_sha256") or "",
                "depends_on": list(r.get("depends_on") or []),
                "inputs": list(r.get("inputs") or []),
                "outputs": list(r.get("outputs") or []),
                "output_dir": str(r.get("output_dir") or "results"),
                "git_commit_sha": r.get("git_commit_sha") or "",
                "wall_time_s": float(r.get("wall_time_s") or 0.0),
                "env_snapshot": _sanitize_text_for_release(str(r.get("env_snapshot") or "")),
            }
        )

    for idx, f in enumerate(loaded_figs):
        src_script = str(f.get("source_script") or "")
        steps.append(
            {
                "id": f"fig:{f.get('figure_label') or f.get('label') or Path(str(f.get('rel_path') or f'fig{idx + 1}')).stem}",
                "kind": "figure",
                "rel_path": str(f.get("rel_path") or ""),
                "source_script": src_script,
                "sha256": str(f.get("sha256") or ""),
                "depends_on": [],
            }
        )

    # Lockfile fingerprints
    lockfiles: dict[str, str] = {}
    for lf in ("pyproject.toml", "requirements.txt", "environment.yml", "uv.lock", "poetry.lock"):
        lp = project_root / lf
        if lp.is_file():
            try:
                digest, _ = sha256_file(lp)
                lockfiles[lf] = digest
            except Exception:
                pass

    return {
        "schema_version": "1.0",
        "generated_at": _utc_now_iso(),
        "step_count": len(steps),
        "lockfiles": lockfiles,
        "steps": steps,
    }


def _infer_croissant_type(values: list[str]) -> str:
    cleaned = [v.strip() for v in values if v is not None and v.strip() != ""]
    if not cleaned:
        return "sc:Text"
    if all(v.lower() in {"true", "false", "0", "1"} for v in cleaned):
        if any(v.lower() in {"true", "false"} for v in cleaned):
            return "sc:Boolean"
    try:
        for v in cleaned:
            int(v)
        return "sc:Integer"
    except ValueError:
        pass
    try:
        for v in cleaned:
            float(v)
        return "sc:Float"
    except ValueError:
        pass
    return "sc:Text"


def _build_manifest_with_budget(manifest: dict[str, Any], max_chars: int = MANIFEST_MAX_CHARS) -> str:
    """Serialize manifest strictly within `max_chars` (~<1,700 tokens) deterministically."""
    raw = json.dumps(manifest, separators=(",", ":"), ensure_ascii=False)
    if len(raw) <= max_chars:
        return json.dumps(manifest, indent=2, ensure_ascii=False)

    trimmed = json.loads(raw)
    lc = trimmed.get("live_continuity")
    if isinstance(lc, dict):
        for key in ("recent_mcp_actions", "recent_commits", "recently_fulfilled_requests", "active_ai_tasks"):
            if key in lc and isinstance(lc[key], list) and len(lc[key]) > 2:
                lc[key] = lc[key][:2]
            if len(json.dumps(trimmed, separators=(",", ":"))) <= max_chars:
                break
    for key in ("runs_summary", "datasets"):
        if key in trimmed and isinstance(trimmed[key], list) and len(trimmed[key]) > 3:
            trimmed[key] = trimmed[key][:3]
        if len(json.dumps(trimmed, separators=(",", ":"))) <= max_chars:
            break
    if isinstance(trimmed.get("live_continuity"), dict):
        trimmed["live_continuity"]["truncated_for_budget"] = True
    out = json.dumps(trimmed, separators=(",", ":"), ensure_ascii=False)
    if len(out) > max_chars:
        trimmed.pop("live_continuity", None)
        out = json.dumps(trimmed, separators=(",", ":"), ensure_ascii=False)
    return out


async def compile_live_ors(
    conn: aiosqlite.Connection,
    project: dict[str, Any],
    *,
    data_dir: Path,
    activity_tracker: Any | None = None,
) -> dict[str, Any]:
    """Compile the fast (<20ms), gitignored live `.ors/` state graph for cross-harness continuity."""
    from openresearchstudio.studio.datasets import list_datasets
    from openresearchstudio.studio.paper_library import list_project_papers
    from openresearchstudio.studio.projects import list_git_commits
    from openresearchstudio.studio.state_machine import build_next_hint, get_gates

    root = Path(project["root_path"])
    pid = str(project["id"])
    slug = str(project["slug"])
    ors_dir = root / ".ors"
    ors_dir.mkdir(parents=True, exist_ok=True)

    gates = await get_gates(conn, pid)
    hint = await build_next_hint(conn, pid)
    datasets = await list_datasets(conn, project_id=pid, allow_raw_rows=False, token_clearance="cloud")
    papers = await list_project_papers(conn, pid, include_abstract=False, limit=500)

    # Runs (SQLite table first, fallback provenance_snapshots)
    runs: list[dict[str, Any]] = []
    try:
        cur = await conn.execute(
            "SELECT * FROM analysis_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50",
            (pid,),
        )
        runs = [dict(r) for r in await cur.fetchall()]
        await cur.close()
    except Exception:
        pass
    if not runs:
        try:
            cur2 = await conn.execute(
                "SELECT id, trigger, git_commit_sha, note, created_at FROM provenance_snapshots WHERE project_id = ? AND trigger LIKE 'analysis_run:%' ORDER BY created_at DESC LIMIT 20",
                (pid,),
            )
            for r in await cur2.fetchall():
                try:
                    meta = json.loads(r["note"] or "{}")
                except Exception:
                    meta = {}
                runs.append(
                    {
                        "id": r["id"],
                        "run_label": str(r["trigger"]).split(":", 1)[-1],
                        "script_path": meta.get("script_path", ""),
                        "dataset_sha256": meta.get("dataset_sha256", ""),
                        "git_commit_sha": r["git_commit_sha"] or "",
                        "metrics_json": json.dumps(meta.get("metrics", {})),
                        "created_at": r["created_at"],
                    }
                )
            await cur2.close()
        except Exception:
            pass

    figures: list[dict[str, Any]] = []
    try:
        cf = await conn.execute(
            "SELECT figure_label, rel_path, source_script, sha256, caption FROM figures WHERE project_id = ?",
            (pid,),
        )
        figures = [dict(r) for r in await cf.fetchall()]
        await cf.close()
    except Exception:
        pass

    ai_tasks: list[dict[str, Any]] = []
    try:
        ct = await conn.execute(
            "SELECT title, phase, status FROM human_ai_tasks WHERE project_id = ? AND owner IN ('ai', 'joint') AND status IN ('in_progress', 'blocked') LIMIT 5",
            (pid,),
        )
        ai_tasks = [dict(r) for r in await ct.fetchall()]
        await ct.close()
    except Exception:
        pass

    open_blockers = 0
    try:
        cc = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM comments WHERE project_id = ? AND status = 'open' AND severity = 'blocker'",
            (pid,),
        )
        cr = await cc.fetchone()
        open_blockers = int(cr["cnt"]) if cr else 0
        await cc.close()
    except Exception:
        pass

    commits = list_git_commits(root, limit=5)
    head_sha = commits[0]["sha"] if commits else None

    recent_actions: list[dict[str, Any]] = []
    if activity_tracker is not None and hasattr(activity_tracker, "snapshot"):
        try:
            snap = activity_tracker.snapshot()
            for ev in (snap.get("recent_activity") or [])[:5]:
                recent_actions.append(
                    {
                        "tool": ev.get("tool_name") or ev.get("tool"),
                        "status": ev.get("status"),
                        "at": ev.get("timestamp") or ev.get("ts"),
                    }
                )
        except Exception:
            pass

    claims = extract_claims_index(root)
    repro = build_repro_recipe(root, runs=runs, figures=figures)

    # Last audit summary if saved
    last_audit_path = ors_dir / "last_audit.json"
    last_audit_summary: dict[str, Any] = {}
    if last_audit_path.is_file():
        try:
            la = json.loads(last_audit_path.read_text(encoding="utf-8", errors="ignore"))
            last_audit_summary = {k: bool(v.get("passed")) for k, v in la.items() if isinstance(v, dict)}
        except Exception:
            pass

    ds_summary = [
        {
            "id": d["id"],
            "name": d["name"],
            "privacy_tier": d["privacy_tier"],
            "sha256_root": str(d.get("sha256_root") or "")[:16],
            "columns_count": len((d.get("schema") or {}).get("columns") or []),
            "unreviewed_high_phi": int(d.get("unreviewed_high_phi_count") or 0),
        }
        for d in datasets
    ]
    runs_summary = [
        {
            "id": s["id"],
            "freshness": s["freshness"],
            "script": s["script_path"],
            "git": s["git_commit_sha"][:8] if s.get("git_commit_sha") else "",
        }
        for s in repro["steps"]
        if s.get("kind") == "analysis_run"
    ][:5]

    manifest: dict[str, Any] = {
        "schema_version": "1.0",
        "mode": "live_workspace",
        "compiled_at": _utc_now_iso(),
        "project": {
            "id": pid,
            "slug": slug,
            "name": project.get("name", slug),
            "domain_pack": project.get("domain_pack", "biomedical-engineering"),
            "rigor_mode": project.get("rigor_mode", "standard"),
            "current_phase": project.get("current_phase", "init"),
            "target_journal_id": project.get("target_journal_id"),
            "reporting_standard": project.get("reporting_standard"),
        },
        "head_git_commit": head_sha,
        "gates_summary": {g["gate_key"]: g["status"] for g in gates},
        "datasets": ds_summary,
        "runs_summary": runs_summary,
        "claims_summary": {
            "count": len(claims),
            "headline": [
                {"id": c["id"], "source": c["source"], "reported": c["reported"]}
                for c in claims[:5]
            ],
        },
        "figures_count": len(figures) if figures else sum(1 for s in repro["steps"] if s.get("kind") == "figure"),
        "citations_summary": {
            "total": len(papers),
            "retracted": sum(1 for p in papers if p.get("is_retracted")),
            "core_cited": sum(1 for p in papers if p.get("purpose") == "core-cited"),
        },
        "auditors_last_status": last_audit_summary,
        "live_continuity": {
            "next_hint": {
                "current_phase": hint.get("current_phase"),
                "pending_human_gate": hint.get("pending_human_gate"),
                "pending_human_gate_status": hint.get("pending_human_gate_status"),
                "open_comments_count": hint.get("open_comments_count", 0),
                "open_blocker_comments": open_blockers,
                "open_human_requests_count": hint.get("open_human_requests_count", 0),
                "open_paywall_count": hint.get("open_paywall_count", 0),
            },
            "active_ai_tasks": ai_tasks,
            "recently_fulfilled_requests": hint.get("recently_fulfilled_human_requests", [])[:2],
            "recent_commits": [
                {"sha": str(c.get("sha") or "")[:8], "subject": str(c.get("subject") or "")[:72]}
                for c in commits[:5]
            ],
            "recent_mcp_actions": recent_actions,
        },
        "pointers": {
            "claims_index": ".ors/claims_index.json",
            "repro_recipe": ".ors/repro_recipe.json",
            "last_audit": ".ors/last_audit.json",
        },
    }

    manifest_text = _build_manifest_with_budget(manifest, max_chars=MANIFEST_MAX_CHARS)
    atomic_write_text(ors_dir / "manifest.json", manifest_text)
    atomic_write_text(
        ors_dir / "claims_index.json",
        json.dumps({"schema_version": "1.0", "claims": claims}, indent=2, ensure_ascii=False),
    )
    atomic_write_text(ors_dir / "repro_recipe.json", json.dumps(repro, indent=2, ensure_ascii=False))

    return {
        "manifest": json.loads(manifest_text),
        "manifest_chars": len(manifest_text),
        "manifest_tokens_est": estimate_tokens(manifest_text),
        "budget_chars": MANIFEST_MAX_CHARS,
        "claims_count": len(claims),
        "claims": claims,
        "repro_recipe": repro,
    }


def _build_croissant_json(
    project: dict[str, Any],
    datasets: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, dict[str, bytes]]:
    """Build conditional MLCommons Croissant 1.0 descriptor + 0-row PHI schema stubs."""
    tabular = [
        d
        for d in datasets
        if (d.get("schema") or {}).get("columns")
        and str((d.get("schema") or {}).get("format") or "").lower() in {".csv", ".tsv", ".xlsx", ".json", ".jsonl"}
    ]
    if not tabular:
        return None, {}

    stubs: dict[str, bytes] = {}
    distributions: list[dict[str, Any]] = []
    record_sets: list[dict[str, Any]] = []

    for d in tabular:
        ds_id = str(d["id"])
        ds_slug = slugify(str(d.get("name") or ds_id), fallback="dataset", max_len=32)
        tier = str(d.get("privacy_tier") or "deidentified")
        schema = d.get("schema") or {}
        cols = [str(c) for c in (schema.get("columns") or [])]
        sample_rows = schema.get("sample_rows") or []
        col_tags = d.get("column_tags") or {}

        file_obj_id = f"file-{ds_slug}"
        if tier == "restricted-phi":
            stub_rel = f"ai_publication/schemas/{ds_slug}_schema_stub.csv"
            buf = io.StringIO()
            writer = csv.writer(buf)
            safe_headers = [f"{c}__REDACTED_PHI_COL" if col_tags.get(c) == "phi" else c for c in cols]
            writer.writerow(safe_headers)
            stubs[stub_rel] = buf.getvalue().encode("utf-8")
            distributions.append(
                {
                    "@type": "cr:FileObject",
                    "@id": file_obj_id,
                    "name": d["name"],
                    "contentUrl": stub_rel,
                    "encodingFormat": "text/csv",
                    "sha256": sha256_bytes(stubs[stub_rel]),
                    "description": "0-real-row schema stub for restricted-phi dataset (no patient records exported).",
                    "conditionsOfAccess": "restricted-phi",
                }
            )
        else:
            distributions.append(
                {
                    "@type": "cr:FileObject",
                    "@id": file_obj_id,
                    "name": d["name"],
                    "sha256": str(d.get("sha256_root") or ""),
                    "encodingFormat": "text/csv" if schema.get("format") in {".csv", ".tsv"} else "application/octet-stream",
                    "conditionsOfAccess": tier,
                }
            )

        fields: list[dict[str, Any]] = []
        for idx, c in enumerate(cols):
            if tier == "restricted-phi" or col_tags.get(c) == "phi":
                dtype = "sc:Text"
            else:
                col_vals = [str(r[idx]) for r in sample_rows if idx < len(r)]
                dtype = _infer_croissant_type(col_vals)
            fields.append(
                {
                    "@type": "cr:Field",
                    "@id": f"{ds_slug}/{slugify(c, fallback=f'c{idx}', max_len=32)}",
                    "name": c,
                    "dataType": dtype,
                    "source": {"fileObject": {"@id": file_obj_id}, "extract": {"column": c}},
                }
            )
        record_sets.append(
            {
                "@type": "cr:RecordSet",
                "@id": f"rs-{ds_slug}",
                "name": str(d["name"]),
                "field": fields,
            }
        )

    croissant = {
        "@context": {
            "@language": "en",
            "@vocab": "https://schema.org/",
            "cr": "http://mlcommons.org/croissant/",
            "sc": "https://schema.org/",
            "recordSet": "cr:recordSet",
            "field": "cr:field",
            "dataType": {"@id": "cr:dataType", "@type": "@vocab"},
            "source": "cr:source",
            "fileObject": "cr:fileObject",
            "extract": "cr:extract",
            "column": "cr:column",
        },
        "@type": "sc:Dataset",
        "name": str(project.get("name") or project.get("slug")),
        "description": str(project.get("description") or ""),
        "conformsTo": "http://mlcommons.org/croissant/1.0",
        "distribution": distributions,
        "recordSet": record_sets,
    }
    return croissant, stubs


def _build_citation_cff(project: dict[str, Any], meta: dict[str, Any]) -> str:
    authors_raw = meta.get("authors") or []
    authors_cff: list[dict[str, str]] = []
    for a in authors_raw:
        if isinstance(a, dict):
            entry: dict[str, str] = {}
            if a.get("family_names") or a.get("family-names"):
                entry["family-names"] = str(a.get("family_names") or a.get("family-names"))
            if a.get("given_names") or a.get("given-names"):
                entry["given-names"] = str(a.get("given_names") or a.get("given-names"))
            if not entry and a.get("name"):
                parts = str(a["name"]).split()
                entry["given-names"] = " ".join(parts[:-1]) if len(parts) > 1 else parts[0]
                if len(parts) > 1:
                    entry["family-names"] = parts[-1]
            if a.get("orcid"):
                entry["orcid"] = str(a["orcid"])
            if entry:
                authors_cff.append(entry)
        elif isinstance(a, str) and a.strip():
            parts = a.strip().split()
            authors_cff.append(
                {
                    "given-names": " ".join(parts[:-1]) if len(parts) > 1 else parts[0],
                    "family-names": parts[-1] if len(parts) > 1 else "",
                }
            )
    if not authors_cff:
        authors_cff = [{"name": "OpenResearchStudio Authors"}]

    cff: dict[str, Any] = {
        "cff-version": "1.2.0",
        "message": "If you use this research artifact (human manuscript or AI-readable twin), please cite it as below.",
        "title": str(project.get("name") or project.get("slug")),
        "type": "dataset",
        "authors": authors_cff,
        "date-released": datetime.now(UTC).strftime("%Y-%m-%d"),
    }
    if meta.get("license"):
        cff["license"] = str(meta["license"])
    if meta.get("keywords"):
        cff["keywords"] = [str(k) for k in meta["keywords"]]
    if meta.get("repository_url"):
        cff["repository-code"] = str(meta["repository_url"])
    return yaml.safe_dump(cff, sort_keys=False, allow_unicode=True)


def build_release_ai_publication(
    project: dict[str, Any],
    *,
    auditor_results: dict[str, Any],
    db_snapshot: dict[str, Any] | None = None,
    included_human_paths: list[str] | tuple[str, ...] = (),
    extra_code_paths: list[str] | tuple[str, ...] = (),
) -> dict[str, bytes]:
    """Build publishable AI-readable release files (`ai_publication/*`, `ro-crate-metadata.json`, `CITATION.cff`)."""
    root = Path(project["root_path"])
    snap = db_snapshot or {}
    meta = _read_project_yaml(root)
    datasets: list[dict[str, Any]] = list(snap.get("datasets") or [])
    papers: list[dict[str, Any]] = list(snap.get("papers") or [])
    gates: list[dict[str, Any]] = list(snap.get("gates") or [])
    runs: list[dict[str, Any]] = list(snap.get("runs") or [])
    figures: list[dict[str, Any]] = list(snap.get("figures") or [])
    revisions: list[dict[str, Any]] = list(snap.get("revisions") or [])

    # Never leak restricted-phi paths or sample rows into publishable projections
    safe_datasets: list[dict[str, Any]] = []
    for d in datasets:
        tier = str(d.get("privacy_tier") or "deidentified")
        ds_id = str(d.get("id") or "")
        safe_datasets.append(
            {
                "id": ds_id,
                "name": str(d.get("name") or ds_id),
                "privacy_tier": tier,
                "identifier": f"urn:ors:restricted-phi:{ds_id}" if tier == "restricted-phi" else str(d.get("sha256_root") or ""),
                "sha256_root": str(d.get("sha256_root") or ""),
                "phi_attestation": d.get("phi_attestation") or {},
                "columns_count": len((d.get("schema") or {}).get("columns") or []),
            }
        )

    claims = extract_claims_index(root)
    repro = build_repro_recipe(root, runs=runs, figures=figures)

    # Self-contained offline JSON-LD 1.1 claim-evidence graph
    graph_nodes: list[dict[str, Any]] = []
    for d in safe_datasets:
        graph_nodes.append(
            {
                "@id": f"#dataset-{d['id']}",
                "@type": "schema:Dataset",
                "schema:name": d["name"],
                "schema:identifier": d["identifier"],
                "ors:privacyTier": d["privacy_tier"],
            }
        )
    for p in papers:
        if p.get("purpose") == "excluded":
            continue
        pid_key = p.get("citation_key") or p.get("id")
        node: dict[str, Any] = {
            "@id": f"#ref-{pid_key}",
            "@type": "schema:ScholarlyArticle",
            "schema:name": str(p.get("title") or ""),
            "ors:isRetracted": bool(p.get("is_retracted")),
        }
        if p.get("doi"):
            node["schema:identifier"] = f"https://doi.org/{p['doi']}"
        if p.get("year"):
            node["schema:datePublished"] = str(p["year"])
        graph_nodes.append(node)
    for step in repro["steps"]:
        if step.get("kind") == "analysis_run":
            graph_nodes.append(
                {
                    "@id": f"#run-{step['id']}",
                    "@type": "prov:Activity",
                    "schema:name": step["id"],
                    "ors:scriptPath": step["script_path"],
                    "ors:scriptSha256": step["script_sha256"],
                    "ors:freshness": step["freshness"],
                }
            )
    for c in claims:
        cnode: dict[str, Any] = {
            "@id": f"#claim-{c['id']}",
            "@type": ["ors:Claim", "prov:Entity"],
            "schema:description": _sanitize_text_for_release(str(c.get("statement") or "")),
            "ors:source": str(c.get("source") or ""),
            "ors:reportedValue": str(c.get("reported") or ""),
        }
        if c.get("manuscript_file"):
            cnode["oa:hasSource"] = c["manuscript_file"]
        if c.get("ci_95"):
            cnode["ors:ci95"] = c["ci_95"]
        if c.get("p_value") is not None:
            cnode["ors:pValue"] = str(c["p_value"])
        if c.get("analysis_run_id"):
            cnode["prov:wasGeneratedBy"] = {"@id": f"#run-{c['analysis_run_id']}"}
        if c.get("dataset_id"):
            cnode["prov:wasDerivedFrom"] = {"@id": f"#dataset-{c['dataset_id']}"}
        graph_nodes.append(cnode)

    claim_graph = {
        "@context": {
            "schema": "https://schema.org/",
            "prov": "http://www.w3.org/ns/prov#",
            "cito": "http://purl.org/spar/cito/",
            "oa": "http://www.w3.org/ns/oa#",
            "ors": "https://openresearchstudio.org/vocab/1.0#",
        },
        "@graph": graph_nodes,
    }

    release_manifest = {
        "schema_version": "1.0",
        "mode": "published_release",
        "generated_at": _utc_now_iso(),
        "project": {
            "slug": project.get("slug"),
            "name": project.get("name") or project.get("slug"),
            "description": _sanitize_text_for_release(str(project.get("description") or "")),
            "domain_pack": project.get("domain_pack", "biomedical-engineering"),
            "rigor_mode": project.get("rigor_mode", "standard"),
            "target_journal_id": project.get("target_journal_id"),
            "reporting_standard": project.get("reporting_standard"),
        },
        "gates_summary": {g["gate_key"]: g["status"] for g in gates},
        "datasets": safe_datasets,
        "claims_count": len(claims),
        "repro_steps_count": repro["step_count"],
        "citations_count": sum(1 for p in papers if p.get("purpose") != "excluded"),
        "auditors_summary": {
            k: {"passed": bool(v.get("passed")), "high_severity_count": int(v.get("high_severity_count") or 0)}
            for k, v in (auditor_results or {}).items()
            if isinstance(v, dict)
        },
        "artifacts": {
            "claim_graph": "ai_publication/claim_graph.jsonld",
            "repro_recipe": "ai_publication/repro_recipe.json",
            "provenance_history": "ai_publication/provenance_history.json",
            "ro_crate": "ro-crate-metadata.json",
            "citation_cff": "CITATION.cff",
        },
    }

    prov_history = {
        "schema_version": "1.0",
        "exported_at": _utc_now_iso(),
        "gates": [
            {
                "gate_key": g["gate_key"],
                "status": g["status"],
                "decided_by": g.get("decided_by"),
                "decided_at": g.get("decided_at"),
                "note": _sanitize_text_for_release(str(g.get("reviewer_note") or "")),
            }
            for g in gates
        ],
        "approved_pivots": [
            {
                "id": r.get("id"),
                "impact_class": r.get("impact_class"),
                "title": r.get("title"),
                "decided_at": r.get("decided_at"),
            }
            for r in revisions
            if r.get("status") == "approved"
        ],
        "waived_findings": [
            {"auditor": aname, "kind": wf.get("kind"), "rationale": (wf.get("waiver") or {}).get("rationale", "")}
            for aname, ares in (auditor_results or {}).items()
            if isinstance(ares, dict)
            for wf in (ares.get("waived_findings") or [])
        ],
    }

    files: dict[str, bytes] = {
        "ai_publication/manifest.json": json.dumps(release_manifest, indent=2, ensure_ascii=False).encode("utf-8"),
        "ai_publication/claim_graph.jsonld": json.dumps(claim_graph, indent=2, ensure_ascii=False).encode("utf-8"),
        "ai_publication/repro_recipe.json": json.dumps(repro, indent=2, ensure_ascii=False).encode("utf-8"),
        "ai_publication/provenance_history.json": json.dumps(prov_history, indent=2, ensure_ascii=False).encode("utf-8"),
        "CITATION.cff": _build_citation_cff(project, meta).encode("utf-8"),
    }

    croissant, stubs = _build_croissant_json(project, datasets)
    if croissant is not None:
        release_manifest["artifacts"]["croissant"] = "ai_publication/croissant.json"
        files["ai_publication/manifest.json"] = json.dumps(release_manifest, indent=2, ensure_ascii=False).encode("utf-8")
        files["ai_publication/croissant.json"] = json.dumps(croissant, indent=2, ensure_ascii=False).encode("utf-8")
        files.update(stubs)

    # RO-Crate 1.1: STRICT hasPart invariant — only paths actually inside the ZIP!
    actual_rel_parts = sorted(set(included_human_paths) | set(extra_code_paths) | set(files.keys()))
    has_part: list[dict[str, str]] = [{"@id": p} for p in actual_rel_parts]
    for d in safe_datasets:
        has_part.append({"@id": f"#dataset-{d['id']}"})

    ro_graph: list[dict[str, Any]] = [
        {
            "@id": "ro-crate-metadata.json",
            "@type": "CreativeWork",
            "conformsTo": {"@id": "https://w3id.org/ro/crate/1.1"},
            "about": {"@id": "./"},
        },
        {
            "@id": "./",
            "@type": "Dataset",
            "name": str(project.get("name") or project.get("slug")),
            "description": _sanitize_text_for_release(str(project.get("description") or "")),
            "datePublished": _utc_now_iso(),
            "hasPart": has_part,
        },
    ]
    for p in actual_rel_parts:
        ro_graph.append({"@id": p, "@type": "File"})
    for d in safe_datasets:
        ro_graph.append(
            {
                "@id": f"#dataset-{d['id']}",
                "@type": "Dataset",
                "name": d["name"],
                "identifier": d["identifier"],
                "conditionsOfAccess": d["privacy_tier"],
            }
        )

    files["ro-crate-metadata.json"] = json.dumps(
        {"@context": "https://w3id.org/ro/crate/1.1/context", "@graph": ro_graph},
        indent=2,
        ensure_ascii=False,
    ).encode("utf-8")
    return files
