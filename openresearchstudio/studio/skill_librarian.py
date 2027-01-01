"""3-tool SQLite FTS5 Skill Librarian with strict precedence, quarantine filtering & JIT truncation."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite
import yaml

from openresearchstudio.paths import resolve_skill_file_path
from openresearchstudio.studio.domain_inference import parse_secondary_domain_packs
from openresearchstudio.studio.preferences import UNIVERSAL_ORS_SKILL_IDS, get_studio_preferences
from openresearchstudio.studio.provenance import sha256_file
from openresearchstudio.studio.state_machine import get_stage_skills

DEFAULT_MAX_CHARS = 8000
GIANT_MCP_PROXY_THRESHOLD = 25

# Bundled third-party skills ship as SKILL.md only; their companion files stay upstream (see NOTICE).
_UPSTREAM_SKILL_REPOS: dict[str, str] = {
    "academic-writing-skills": "WenyuChiou/academic-writing-skills",
    "claude-scientific-writer": "K-Dense-AI/claude-scientific-writer",
    "medical-research-skills": "aipoch/medical-research-skills",
    "pfc-scientific-research-agent": "ywk20030521/pfc-scientific-research-agent",
    "science-superpowers": "K-Dense-AI/science-superpowers",
    "scientific-agent-skills": "K-Dense-AI/scientific-agent-skills",
    "scientific-agents": "K-Dense-AI/scientific-agents",
}
_COMPANION_FILE_RE = re.compile(
    r"(?<![\w/.-])((?:references|scripts|assets|templates|resources)/[\w./-]*\w\.\w{1,5})\b"
)

_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_JA_KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
_KO_HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff]")

_SORT_SQL: dict[str, str] = {
    "precedence": "s.precedence DESC, s.name ASC",
    "name_asc": "LOWER(s.name) ASC, s.precedence DESC",
    "name_desc": "LOWER(s.name) DESC, s.precedence DESC",
    "domain": "LOWER(s.domain) ASC, s.precedence DESC, LOWER(s.name) ASC",
    "enabled": "s.enabled DESC, s.precedence DESC, LOWER(s.name) ASC",
}

VALID_SKILL_PRESETS = frozenset(
    {
        "biomedical_core",
        "mathematics_core",
        "cs_ai_core",
        "physics_engineering_core",
        "biology_core",
        "neuroscience_psych_core",
        "chemistry_materials_core",
        "earth_climate_core",
        "stats_ds_core",
        "econ_finance_core",
        "social_policy_core",
        "humanities_law_core",
        "english_only",
        "disable_non_english",
        "disable_personas",
        "enable_all_english",
        "reset_to_active_fields",
    }
)

_CORE_PRESET_DOMAINS: dict[str, str] = {
    "biomedical_core": "biomedical-engineering",
    "mathematics_core": "mathematics",
    "cs_ai_core": "computer-science-ai",
    "physics_engineering_core": "physics-and-engineering",
    "biology_core": "biology-and-life-sciences",
    "neuroscience_psych_core": "neuroscience-and-psychology",
    "chemistry_materials_core": "chemistry-and-materials",
    "earth_climate_core": "earth-climate-and-environment",
    "stats_ds_core": "statistics-and-data-science",
    "econ_finance_core": "economics-and-finance",
    "social_policy_core": "social-sciences-and-policy",
    "humanities_law_core": "humanities-law-and-interdisciplinary",
}

_UNIVERSAL_ORS_SKILL_IDS: tuple[str, ...] = UNIVERSAL_ORS_SKILL_IDS

# Built-in Studio methodology skills that stay enabled across all projects and cannot be disabled.
CORE_PROTECTED_SKILL_IDS: frozenset[str] = frozenset(UNIVERSAL_ORS_SKILL_IDS)


def is_core_protected_skill(skill_id: str) -> bool:
    """Return True if `skill_id` is a built-in core Studio methodology skill."""
    return skill_id in CORE_PROTECTED_SKILL_IDS


class CoreSkillProtectedError(ValueError):
    """Raised when an operation attempts to disable a built-in core Studio skill."""


def _default_skill_enabled(
    *,
    skill_id: str,
    domain: str,
    origin: str,
    language: str,
    audit_status: str,
    enabled_packs: set[str],
    include_non_english: bool,
    base_enabled: bool = True,
) -> bool:
    if audit_status == "quarantined":
        return False
    if is_core_protected_skill(skill_id):
        return True
    if language != "en":
        return bool(include_non_english)
    is_subject_skill = (
        domain not in {"general", "lab", "project"}
        and origin not in {"lab_overlay", "project_overlay"}
    )
    if is_subject_skill and domain not in enabled_packs:
        return False
    return bool(base_enabled)


def _infer_overlay_language(name: str, description: str, body: str) -> str:
    name_l = name.lower().strip()
    if name_l.endswith(("-zh-cn", "-zh-tw", "-zh")) or name_l == "nsfc-grant-writer":
        return "zh"
    if name_l.endswith(("-ja", "-jp")):
        return "ja"
    if name_l.endswith(("-ko", "-kr")):
        return "ko"
    meta_text = f"{name} {description}".strip()
    sample = body[:600].strip()
    if len(_JA_KANA_RE.findall(meta_text)) >= 4 or len(_JA_KANA_RE.findall(sample)) / max(1, len(sample)) > 0.10:
        return "ja"
    if len(_KO_HANGUL_RE.findall(meta_text)) >= 4 or len(_KO_HANGUL_RE.findall(sample)) / max(1, len(sample)) > 0.10:
        return "ko"
    if (
        len(_CJK_RE.findall(meta_text)) / max(1, len(meta_text)) >= 0.25
        or len(_CJK_RE.findall(sample)) / max(1, len(sample)) >= 0.30
    ):
        return "zh"
    return "en"


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse_frontmatter(text: str) -> tuple[dict[str, str], str]:
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    header = text[3:end]
    body = text[end + 4 :].lstrip("\n")
    try:
        loaded = yaml.safe_load(header)
        if isinstance(loaded, dict):
            meta: dict[str, str] = {}
            for k, v in loaded.items():
                if v is None:
                    continue
                if isinstance(v, (str, int, float, bool)):
                    meta[str(k).strip().lower()] = str(v).strip()
            return meta, body
    except Exception:
        pass
    meta = {}
    for line in header.splitlines():
        if line.startswith((" ", "\t")) or ":" not in line:
            continue
        k, v = line.split(":", 1)
        meta[k.strip().lower()] = v.strip().strip('"').strip("'")
    return meta, body


def _extract_section(markdown: str, section: str) -> str:
    target = section.strip().lower()
    lines = markdown.splitlines()
    captured: list[str] = []
    capturing = False
    capture_level = 0
    for line in lines:
        m = re.match(r"^(#{1,6})\s+(.*)$", line)
        if m:
            lvl = len(m.group(1))
            heading = m.group(2).strip().lower()
            if capturing and lvl <= capture_level:
                break
            if not capturing and target in heading:
                capturing = True
                capture_level = lvl
                captured.append(line)
                continue
        if capturing:
            captured.append(line)
    return "\n".join(captured) if captured else markdown


async def sync_skill_catalog(
    conn: aiosqlite.Connection,
    *,
    catalog_path: Path | None = None,
    custom_skills_dir: Path | None = None,
    project_skills_dir: Path | None = None,
    project_id: str | None = None,
) -> dict[str, int]:
    """Load audited catalog + lab/project overlay skills into SQLite + FTS5.

    Preserves explicit user overrides from `skill_preferences` and defaults
    non-English skills to disabled unless overridden or enabled via
    `studio_preferences['include_non_english_skills']`.
    """
    now = _utc_now_iso()
    loaded = 0
    quarantined = 0
    non_english = 0
    disabled = 0

    prefs = await get_studio_preferences(conn)
    include_non_english = bool(prefs.get("include_non_english_skills", False))
    enabled_packs = set(prefs.get("enabled_domain_packs") or [])

    ov_cur = await conn.execute("SELECT skill_id, enabled FROM skill_preferences")
    try:
        overrides = {str(r["skill_id"]): bool(r["enabled"]) for r in await ov_cur.fetchall()}
    finally:
        await ov_cur.close()

    has_catalog = bool(catalog_path and catalog_path.exists())
    if has_catalog:
        await conn.execute("DELETE FROM skills WHERE origin IN ('builtin', 'domain_pack')")
    if custom_skills_dir is not None:
        await conn.execute("DELETE FROM skills WHERE origin = 'lab_overlay'")
    if project_id is not None:
        await conn.execute("DELETE FROM skills WHERE origin = 'project_overlay' AND project_id = ?", (project_id,))

    records: list[dict[str, Any]] = []
    if has_catalog and catalog_path is not None:
        data = json.loads(catalog_path.read_text(encoding="utf-8"))
        for entry in data.get("skills", []):
            records.append(entry)

    # Lab overlays (precedence 50)
    if custom_skills_dir and custom_skills_dir.exists():
        for sk in sorted(custom_skills_dir.rglob("SKILL.md")):
            raw_text = sk.read_text(encoding="utf-8", errors="ignore")
            meta, body = _parse_frontmatter(raw_text)
            sha, _ = sha256_file(sk)
            sk_name = meta.get("name", sk.parent.name)
            sk_desc = meta.get("description", "Custom lab skill overlay.")
            records.append(
                {
                    "id": f"lab:{sk.parent.name}",
                    "name": sk_name,
                    "description": sk_desc,
                    "domain": meta.get("domain", "lab"),
                    "phase": meta.get("phase", "any"),
                    "category": "lab",
                    "rigidity": meta.get("rigidity", "flexible"),
                    "origin": "lab_overlay",
                    "project_id": None,
                    "source_repo": "custom_skills",
                    "license": "LAB-CUSTOM",
                    "language": meta.get("language") or _infer_overlay_language(sk_name, sk_desc, body),
                    "audit_status": "verified",
                    "audit_notes": "Local user/lab overlay.",
                    "file_path": str(sk.resolve()),
                    "sha256": sha,
                    "precedence": 50,
                    "enabled": True,
                }
            )

    # Project overlays (precedence 100)
    if project_skills_dir and project_skills_dir.exists() and project_id:
        for sk in sorted(project_skills_dir.rglob("SKILL.md")):
            raw_text = sk.read_text(encoding="utf-8", errors="ignore")
            meta, body = _parse_frontmatter(raw_text)
            sha, _ = sha256_file(sk)
            sk_name = meta.get("name", sk.parent.name)
            sk_desc = meta.get("description", "Project-local skill overlay.")
            records.append(
                {
                    "id": f"proj:{project_id[:8]}:{sk.parent.name}",
                    "name": sk_name,
                    "description": sk_desc,
                    "domain": meta.get("domain", "project"),
                    "phase": meta.get("phase", "any"),
                    "category": "lab",
                    "rigidity": meta.get("rigidity", "flexible"),
                    "origin": "project_overlay",
                    "project_id": project_id,
                    "source_repo": "project_skills",
                    "license": "PROJECT-CUSTOM",
                    "language": meta.get("language") or _infer_overlay_language(sk_name, sk_desc, body),
                    "audit_status": "verified",
                    "audit_notes": "Project-specific overlay.",
                    "file_path": str(sk.resolve()),
                    "sha256": sha,
                    "precedence": 100,
                    "enabled": True,
                }
            )

    for rec in records:
        if rec.get("audit_status") == "quarantined":
            quarantined += 1
        lang = str(rec.get("language") or "en")
        if lang != "en":
            non_english += 1
        rec_domain = str(rec.get("domain") or "general")
        rec_origin = str(rec.get("origin") or "builtin")
        rec_audit = str(rec.get("audit_status") or "pending")
        if rec_audit == "quarantined":
            enabled_int = 0
        elif is_core_protected_skill(str(rec["id"])):
            # Core built-in Studio methodology skills always stay active even if a stale override exists.
            enabled_int = 1
        elif rec["id"] in overrides:
            enabled_int = 1 if overrides[rec["id"]] else 0
        else:
            enabled_int = (
                1
                if _default_skill_enabled(
                    skill_id=str(rec["id"]),
                    domain=rec_domain,
                    origin=rec_origin,
                    language=lang,
                    audit_status=rec_audit,
                    enabled_packs=enabled_packs,
                    include_non_english=include_non_english,
                    base_enabled=bool(rec.get("enabled", True)),
                )
                else 0
            )
        if enabled_int == 0:
            disabled += 1
        await conn.execute(
            """
            INSERT OR REPLACE INTO skills (
                id, name, description, domain, phase, category, rigidity,
                origin, project_id, source_repo, license, audit_status, audit_notes,
                file_path, sha256, precedence, enabled, language, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                rec["id"],
                rec["name"],
                rec.get("description", "")[:1000],
                rec.get("domain", "general"),
                rec.get("phase", "any"),
                rec.get("category", "domain"),
                rec.get("rigidity", "flexible"),
                rec.get("origin", "builtin"),
                rec.get("project_id"),
                rec.get("source_repo", ""),
                rec.get("license", "MIT"),
                rec.get("audit_status", "pending"),
                rec.get("audit_notes", ""),
                rec["file_path"],
                rec.get("sha256", ""),
                int(rec.get("precedence", 10)),
                enabled_int,
                lang,
                now,
            ),
        )
        if rec.get("audit_status") != "quarantined":
            loaded += 1

    # Always rebuild FTS5 from ALL rows currently in `skills` so project_overlay skills
    # and built-in skills are NEVER erased when syncing a single custom skill or voice overlay.
    await conn.execute("DELETE FROM skills_fts")
    cur_all = await conn.execute(
        "SELECT id, name, description, domain, phase, category FROM skills WHERE audit_status != 'quarantined'"
    )
    all_rows = await cur_all.fetchall()
    await cur_all.close()
    await conn.executemany(
        "INSERT INTO skills_fts (id, name, description, domain, phase, category) VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                r["id"],
                r["name"],
                r["description"],
                r["domain"],
                r["phase"],
                r["category"],
            )
            for r in all_rows
        ],
    )

    await conn.commit()
    return {
        "indexed_searchable": loaded,
        "quarantined": quarantined,
        "total_rows": len(records),
        "non_english": non_english,
        "disabled": disabled,
    }


def _build_skill_filters(
    *,
    domain: str | None = None,
    phase: str | None = None,
    category: str | None = None,
    source_repo: str | None = None,
    language: str | None = None,
    enabled_filter: str = "enabled",
    audit_status: str | None = None,
    include_quarantined: bool = False,
) -> tuple[list[str], list[Any], bool]:
    clauses: list[str] = []
    params: list[Any] = []
    allow_quarantined = include_quarantined

    if enabled_filter == "enabled":
        clauses.append("s.enabled = 1")
    elif enabled_filter == "disabled":
        clauses.append("s.enabled = 0")
    elif enabled_filter != "all":
        raise ValueError(f"Invalid enabled_filter: {enabled_filter!r}")

    if audit_status and audit_status != "all":
        if audit_status not in {"verified", "patched", "quarantined", "pending"}:
            raise ValueError(f"Invalid audit_status: {audit_status!r}")
        clauses.append("s.audit_status = ?")
        params.append(audit_status)
        if audit_status == "quarantined":
            allow_quarantined = True
    elif audit_status == "all":
        allow_quarantined = True
    elif not include_quarantined:
        clauses.append("s.audit_status != 'quarantined'")

    if domain and domain != "all":
        clauses.append("(s.domain = ? OR s.domain = 'general')")
        params.append(domain)
    if phase and phase != "all":
        clauses.append("(s.phase = ? OR s.phase = 'any')")
        params.append(phase)
    if category and category != "all":
        clauses.append("s.category = ?")
        params.append(category)
    if source_repo and source_repo != "all":
        clauses.append("s.source_repo = ?")
        params.append(source_repo)
    if language and language != "all":
        if language == "non_en":
            clauses.append("s.language != 'en'")
        else:
            clauses.append("s.language = ?")
            params.append(language)

    return clauses, params, allow_quarantined


async def get_skill_counts(conn: aiosqlite.Connection) -> dict[str, int]:
    core_ids = sorted(CORE_PROTECTED_SKILL_IDS)
    core_ph = ",".join("?" for _ in core_ids)
    cur = await conn.execute(
        f"""
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN audit_status = 'verified' THEN 1 ELSE 0 END), 0) AS verified,
            COALESCE(SUM(CASE WHEN audit_status = 'patched' THEN 1 ELSE 0 END), 0) AS patched,
            COALESCE(SUM(CASE WHEN audit_status = 'quarantined' THEN 1 ELSE 0 END), 0) AS quarantined,
            COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled,
            COALESCE(SUM(CASE WHEN enabled = 0 THEN 1 ELSE 0 END), 0) AS disabled,
            COALESCE(SUM(CASE WHEN language != 'en' THEN 1 ELSE 0 END), 0) AS non_english,
            COALESCE(SUM(CASE WHEN id IN ({core_ph}) AND audit_status != 'quarantined' THEN 1 ELSE 0 END), 0) AS core_protected
        FROM skills
        """,
        core_ids,
    )
    row = await cur.fetchone()
    await cur.close()
    ov_cur = await conn.execute(
        f"""
        SELECT COUNT(*) AS cnt
        FROM skill_preferences p
        JOIN skills s ON s.id = p.skill_id
        WHERE s.id NOT IN ({core_ph})
        """,
        core_ids,
    )
    ov_row = await ov_cur.fetchone()
    await ov_cur.close()
    return {
        "total": int(row["total"]) if row else 0,
        "verified": int(row["verified"]) if row else 0,
        "patched": int(row["patched"]) if row else 0,
        "quarantined": int(row["quarantined"]) if row else 0,
        "enabled": int(row["enabled"]) if row else 0,
        "disabled": int(row["disabled"]) if row else 0,
        "non_english": int(row["non_english"]) if row else 0,
        "core_protected": int(row["core_protected"]) if row else 0,
        "overrides": int(ov_row["cnt"]) if ov_row else 0,
    }


async def get_skill_facets(conn: aiosqlite.Connection) -> dict[str, list[dict[str, Any]]]:
    facets: dict[str, list[dict[str, Any]]] = {}
    for col, key in (
        ("domain", "domains"),
        ("category", "categories"),
        ("source_repo", "source_repos"),
        ("language", "languages"),
    ):
        cur = await conn.execute(
            f"SELECT {col} AS val, COUNT(*) AS cnt FROM skills GROUP BY {col} ORDER BY cnt DESC, val ASC"
        )
        facets[key] = [{"value": str(r["val"]), "count": int(r["cnt"])} for r in await cur.fetchall()]
        await cur.close()
    return facets


async def skills_search(
    conn: aiosqlite.Connection,
    *,
    query: str = "",
    domain: str | None = None,
    phase: str | None = None,
    category: str | None = None,
    source_repo: str | None = None,
    language: str | None = None,
    enabled_filter: str = "enabled",
    audit_status: str | None = None,
    include_quarantined: bool = False,
    sort: str = "precedence",
    limit: int = 10,
    offset: int = 0,
) -> list[dict[str, Any]]:
    bounded_limit = max(1, min(100, limit))
    bounded_offset = max(0, offset)
    clauses, params, allow_quarantined = _build_skill_filters(
        domain=domain,
        phase=phase,
        category=category,
        source_repo=source_repo,
        language=language,
        enabled_filter=enabled_filter,
        audit_status=audit_status,
        include_quarantined=include_quarantined,
    )
    where_base = " AND ".join(clauses) if clauses else "1=1"
    order_sql = _SORT_SQL.get(sort, _SORT_SQL["precedence"])
    raw_q = query.strip()
    has_non_ascii = any(ord(ch) > 127 for ch in raw_q)
    q_clean = " ".join(tok for tok in re.sub(r"[^A-Za-z0-9_-]+", " ", raw_q).split() if len(tok) >= 2)

    if raw_q and has_non_ascii:
        like_pat = f"%{raw_q}%"
        sql = f"""
            SELECT s.id, s.name, s.description, s.domain, s.phase, s.category,
                   s.rigidity, s.origin, s.source_repo, s.license, s.audit_status,
                   s.precedence, s.language, s.enabled
            FROM skills s
            WHERE {where_base}
              AND (s.name LIKE ? OR s.description LIKE ? OR s.domain LIKE ? OR s.category LIKE ?)
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
        """
        exec_params = [*params, like_pat, like_pat, like_pat, like_pat, bounded_limit, bounded_offset]
    elif q_clean and not allow_quarantined:
        fts_query = " OR ".join(f'"{tok}"*' for tok in q_clean.split()[:8])
        fts_order = "s.precedence DESC, rank" if sort == "precedence" else order_sql
        sql = f"""
            SELECT s.id, s.name, s.description, s.domain, s.phase, s.category,
                   s.rigidity, s.origin, s.source_repo, s.license, s.audit_status,
                   s.precedence, s.language, s.enabled
            FROM skills_fts f
            JOIN skills s ON s.id = f.id
            WHERE skills_fts MATCH ? AND {where_base}
            ORDER BY {fts_order}
            LIMIT ? OFFSET ?
        """
        exec_params = [fts_query, *params, bounded_limit, bounded_offset]
    elif q_clean:
        like_pat = f"%{q_clean.split()[0]}%"
        sql = f"""
            SELECT s.id, s.name, s.description, s.domain, s.phase, s.category,
                   s.rigidity, s.origin, s.source_repo, s.license, s.audit_status,
                   s.precedence, s.language, s.enabled
            FROM skills s
            WHERE {where_base}
              AND (LOWER(s.name) LIKE LOWER(?) OR LOWER(s.description) LIKE LOWER(?))
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
        """
        exec_params = [*params, like_pat, like_pat, bounded_limit, bounded_offset]
    else:
        sql = f"""
            SELECT s.id, s.name, s.description, s.domain, s.phase, s.category,
                   s.rigidity, s.origin, s.source_repo, s.license, s.audit_status,
                   s.precedence, s.language, s.enabled
            FROM skills s
            WHERE {where_base}
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
        """
        exec_params = [*params, bounded_limit, bounded_offset]

    cur = await conn.execute(sql, exec_params)
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    for r in rows:
        r["enabled"] = bool(r["enabled"])
        r["is_core"] = is_core_protected_skill(str(r["id"]))
    return rows


async def query_skills_catalog(
    conn: aiosqlite.Connection,
    *,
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
    """Paginated skill catalog query returning matching skills, filtered total, global counts, and facets."""
    clauses, params, allow_quarantined = _build_skill_filters(
        domain=domain,
        phase=phase,
        category=category,
        source_repo=source_repo,
        language=language,
        enabled_filter=enabled_filter,
        audit_status=audit_status,
        include_quarantined=include_quarantined,
    )
    where_base = " AND ".join(clauses) if clauses else "1=1"
    raw_q = query.strip()
    has_non_ascii = any(ord(ch) > 127 for ch in raw_q)
    q_clean = " ".join(tok for tok in re.sub(r"[^A-Za-z0-9_-]+", " ", raw_q).split() if len(tok) >= 2)

    if raw_q and has_non_ascii:
        like_pat = f"%{raw_q}%"
        cnt_sql = f"""
            SELECT COUNT(*) AS cnt FROM skills s
            WHERE {where_base}
              AND (s.name LIKE ? OR s.description LIKE ? OR s.domain LIKE ? OR s.category LIKE ?)
        """
        cnt_params = [*params, like_pat, like_pat, like_pat, like_pat]
    elif q_clean and not allow_quarantined:
        fts_query = " OR ".join(f'"{tok}"*' for tok in q_clean.split()[:8])
        cnt_sql = f"""
            SELECT COUNT(*) AS cnt FROM skills_fts f
            JOIN skills s ON s.id = f.id
            WHERE skills_fts MATCH ? AND {where_base}
        """
        cnt_params = [fts_query, *params]
    elif q_clean:
        like_pat = f"%{q_clean.split()[0]}%"
        cnt_sql = f"""
            SELECT COUNT(*) AS cnt FROM skills s
            WHERE {where_base}
              AND (LOWER(s.name) LIKE LOWER(?) OR LOWER(s.description) LIKE LOWER(?))
        """
        cnt_params = [*params, like_pat, like_pat]
    else:
        cnt_sql = f"SELECT COUNT(*) AS cnt FROM skills s WHERE {where_base}"
        cnt_params = list(params)

    cur = await conn.execute(cnt_sql, cnt_params)
    cnt_row = await cur.fetchone()
    await cur.close()
    total = int(cnt_row["cnt"]) if cnt_row else 0

    items = await skills_search(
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
    return {
        "skills": items,
        "total": total,
        "counts": await get_skill_counts(conn),
        "facets": await get_skill_facets(conn),
    }


async def set_skill_enabled(
    conn: aiosqlite.Connection,
    skill_id: str,
    enabled: bool,
) -> dict[str, Any]:
    """Enable or disable a single skill and persist the override in `skill_preferences`."""
    cur = await conn.execute(
        "SELECT id, name, language, audit_status FROM skills WHERE id = ?",
        (skill_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Skill not found: {skill_id!r}")
    if not enabled and is_core_protected_skill(skill_id):
        raise CoreSkillProtectedError(
            f"Built-in core Studio methodology skill {skill_id!r} cannot be disabled."
        )

    now = _utc_now_iso()
    en_int = 1 if enabled else 0
    await conn.execute(
        """
        INSERT INTO skill_preferences (skill_id, enabled, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(skill_id) DO UPDATE SET
            enabled = excluded.enabled,
            updated_at = excluded.updated_at
        """,
        (skill_id, en_int, now),
    )
    await conn.execute(
        "UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?",
        (en_int, now, skill_id),
    )
    await conn.commit()
    return {
        "id": str(row["id"]),
        "name": str(row["name"]),
        "language": str(row["language"]),
        "audit_status": str(row["audit_status"]),
        "enabled": bool(en_int),
        "is_core": is_core_protected_skill(str(row["id"])),
        "updated_at": now,
    }


async def _apply_skill_toggle_ids(
    conn: aiosqlite.Connection,
    skill_ids: list[str],
    enabled: bool,
    now: str,
) -> int:
    # Skip core protected skills so we never store redundant or stale overrides for them.
    mutable_ids = [sid for sid in skill_ids if not is_core_protected_skill(sid)]
    if not mutable_ids:
        return 0
    en_int = 1 if enabled else 0
    await conn.executemany(
        """
        INSERT INTO skill_preferences (skill_id, enabled, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(skill_id) DO UPDATE SET
            enabled = excluded.enabled,
            updated_at = excluded.updated_at
        """,
        [(sid, en_int, now) for sid in mutable_ids],
    )
    await conn.executemany(
        "UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?",
        [(en_int, now, sid) for sid in mutable_ids],
    )
    return len(mutable_ids)


async def reset_skill_overrides(conn: aiosqlite.Connection) -> dict[str, Any]:
    """Clear all manual `skill_preferences` overrides and re-apply active-field defaults."""
    now = _utc_now_iso()
    ov_cur = await conn.execute("SELECT COUNT(*) AS cnt FROM skill_preferences")
    ov_row = await ov_cur.fetchone()
    await ov_cur.close()
    cleared_overrides = int(ov_row["cnt"]) if ov_row else 0

    await conn.execute("DELETE FROM skill_preferences")

    prefs = await get_studio_preferences(conn)
    enabled_packs = set(prefs.get("enabled_domain_packs") or [])
    include_non_english = bool(prefs.get("include_non_english_skills", False))

    cur = await conn.execute(
        "SELECT id, domain, origin, language, audit_status, enabled FROM skills"
    )
    rows = await cur.fetchall()
    await cur.close()

    updates: list[tuple[int, str, str]] = []
    for row in rows:
        sid = str(row["id"])
        desired = (
            1
            if _default_skill_enabled(
                skill_id=sid,
                domain=str(row["domain"] or "general"),
                origin=str(row["origin"] or "builtin"),
                language=str(row["language"] or "en"),
                audit_status=str(row["audit_status"] or "pending"),
                enabled_packs=enabled_packs,
                include_non_english=include_non_english,
                # All non-quarantined English catalog skills default to enabled=True.
                base_enabled=True,
            )
            else 0
        )
        if int(row["enabled"]) != desired:
            updates.append((desired, now, sid))

    if updates:
        await conn.executemany(
            "UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?",
            updates,
        )

    await conn.commit()
    return {
        "cleared_overrides": cleared_overrides,
        "updated_count": len(updates),
        "enabled_domain_packs": sorted(enabled_packs),
        "include_non_english_skills": include_non_english,
        "counts": await get_skill_counts(conn),
    }


async def bulk_toggle_skills(
    conn: aiosqlite.Connection,
    *,
    enabled: bool = True,
    skill_ids: list[str] | None = None,
    domain: str | None = None,
    category: str | None = None,
    language: str | None = None,
    source_repo: str | None = None,
    preset: str | None = None,
) -> dict[str, Any]:
    """Bulk enable/disable skills by explicit IDs, filters, or named preset.

    Every changed skill writes an explicit row to `skill_preferences` so choices
    survive `sync_skill_catalog` reloads. Built-in core Studio methodology skills
    cannot be disabled and are always preserved.
    """
    now = _utc_now_iso()
    updated = 0
    skipped_core_count = 0

    if preset is not None:
        if preset not in VALID_SKILL_PRESETS:
            raise ValueError(f"Unknown skill preset: {preset!r}. Expected one of {sorted(VALID_SKILL_PRESETS)}")

        if preset == "reset_to_active_fields":
            res = await reset_skill_overrides(conn)
            return {
                "updated_count": res["updated_count"],
                "cleared_overrides": res["cleared_overrides"],
                "enabled": True,
                "preset": preset,
                "skipped_core_count": 0,
                "counts": res["counts"],
            }

        if preset in _CORE_PRESET_DOMAINS:
            target_domain = _CORE_PRESET_DOMAINS[preset]
            keep_ids = list(_UNIVERSAL_ORS_SKILL_IDS)
            if target_domain == "computer-science-ai":
                keep_ids.append("ors:leakage-free-ml-training")
            ph = ",".join("?" for _ in keep_ids)
            cur_on = await conn.execute(
                f"""
                SELECT id FROM skills
                WHERE audit_status != 'quarantined'
                  AND language = 'en'
                  AND (
                    origin IN ('lab_overlay', 'project_overlay')
                    OR domain = ?
                    OR id IN ({ph})
                    OR category IN ('process', 'writing', 'lab')
                  )
                """,
                [target_domain, *keep_ids],
            )
            on_ids = [str(r["id"]) for r in await cur_on.fetchall()]
            await cur_on.close()
            cur_off = await conn.execute(
                f"""
                SELECT id FROM skills
                WHERE language != 'en'
                   OR category = 'persona'
                   OR (
                     domain NOT IN (?, 'general', 'lab', 'project')
                     AND origin NOT IN ('lab_overlay', 'project_overlay')
                     AND id NOT IN ({ph})
                   )
                """,
                [target_domain, *keep_ids],
            )
            raw_off_ids = [str(r["id"]) for r in await cur_off.fetchall()]
            await cur_off.close()
            off_ids = [sid for sid in raw_off_ids if not is_core_protected_skill(sid)]
            skipped_core_count = len(raw_off_ids) - len(off_ids)
            off_set = set(off_ids)
            on_ids = [sid for sid in on_ids if sid not in off_set]
            updated += await _apply_skill_toggle_ids(conn, on_ids, True, now)
            updated += await _apply_skill_toggle_ids(conn, off_ids, False, now)
        elif preset == "english_only":
            # Only hide non-English skills and keep core methodology skills active;
            # never secretly enable generic personas or inactive-field skills.
            cur_off = await conn.execute("SELECT id FROM skills WHERE language != 'en'")
            raw_off_ids = [str(r["id"]) for r in await cur_off.fetchall()]
            await cur_off.close()
            off_ids = [sid for sid in raw_off_ids if not is_core_protected_skill(sid)]
            skipped_core_count = len(raw_off_ids) - len(off_ids)
            updated += await _apply_skill_toggle_ids(conn, off_ids, False, now)
            core_ids = sorted(CORE_PROTECTED_SKILL_IDS)
            core_ph = ",".join("?" for _ in core_ids)
            cur_core = await conn.execute(
                f"SELECT id FROM skills WHERE id IN ({core_ph}) AND audit_status != 'quarantined' AND enabled = 0",
                core_ids,
            )
            core_enable_ids = [str(r["id"]) for r in await cur_core.fetchall()]
            await cur_core.close()
            updated += await _apply_skill_toggle_ids(conn, core_enable_ids, True, now)
        elif preset == "disable_non_english":
            cur = await conn.execute("SELECT id FROM skills WHERE language != 'en'")
            raw_ids = [str(r["id"]) for r in await cur.fetchall()]
            await cur.close()
            ids = [sid for sid in raw_ids if not is_core_protected_skill(sid)]
            skipped_core_count = len(raw_ids) - len(ids)
            updated += await _apply_skill_toggle_ids(conn, ids, False, now)
        elif preset == "disable_personas":
            cur = await conn.execute("SELECT id FROM skills WHERE category = 'persona'")
            raw_ids = [str(r["id"]) for r in await cur.fetchall()]
            await cur.close()
            ids = [sid for sid in raw_ids if not is_core_protected_skill(sid)]
            skipped_core_count = len(raw_ids) - len(ids)
            updated += await _apply_skill_toggle_ids(conn, ids, False, now)
        elif preset == "enable_all_english":
            cur = await conn.execute(
                "SELECT id FROM skills WHERE language = 'en' AND audit_status != 'quarantined'"
            )
            ids = [str(r["id"]) for r in await cur.fetchall()]
            await cur.close()
            updated += await _apply_skill_toggle_ids(conn, ids, True, now)
    else:
        clauses: list[str] = []
        params: list[Any] = []
        if skill_ids:
            placeholders = ",".join("?" for _ in skill_ids)
            clauses.append(f"id IN ({placeholders})")
            params.extend(skill_ids)
        if domain and domain != "all":
            clauses.append("domain = ?")
            params.append(domain)
        if category and category != "all":
            clauses.append("category = ?")
            params.append(category)
        if source_repo and source_repo != "all":
            clauses.append("source_repo = ?")
            params.append(source_repo)
        if language and language != "all":
            if language == "non_en":
                clauses.append("language != 'en'")
            else:
                clauses.append("language = ?")
                params.append(language)
        if not clauses:
            raise ValueError("Provide preset, skill_ids, or at least one filter (domain, category, language, source_repo).")
        if enabled:
            clauses.append("audit_status != 'quarantined'")
        cur = await conn.execute(f"SELECT id FROM skills WHERE {' AND '.join(clauses)}", params)
        target_ids = [str(r["id"]) for r in await cur.fetchall()]
        await cur.close()
        if not enabled:
            mutable_ids = [sid for sid in target_ids if not is_core_protected_skill(sid)]
            protected_ids = [sid for sid in target_ids if is_core_protected_skill(sid)]
            skipped_core_count = len(protected_ids)
            if skill_ids and protected_ids and not mutable_ids:
                raise CoreSkillProtectedError(
                    "Built-in core Studio methodology skills cannot be disabled: "
                    + ", ".join(sorted(protected_ids))
                )
            target_ids = mutable_ids
        updated = await _apply_skill_toggle_ids(conn, target_ids, enabled, now)

    await conn.commit()
    return {
        "updated_count": updated,
        "enabled": enabled,
        "preset": preset,
        "skipped_core_count": skipped_core_count,
        "counts": await get_skill_counts(conn),
    }


async def skills_recommend(
    conn: aiosqlite.Connection,
    *,
    phase: str,
    domain_pack: str = "biomedical-engineering",
    secondary_domain_packs: list[str] | None = None,
    project_context: str = "",
    limit: int = 8,
) -> list[dict[str, Any]]:
    sec_packs = parse_secondary_domain_packs(secondary_domain_packs, primary=domain_pack)
    preferred_names = get_stage_skills(phase, domain_pack, secondary_domain_packs=sec_packs)
    found: list[dict[str, Any]] = []
    seen: set[str] = set()
    sec_sql = ",".join("?" for _ in sec_packs) if sec_packs else ""
    domain_rank_sql = (
        f"CASE WHEN domain = ? THEN 0 WHEN domain IN ({sec_sql}) THEN 1 WHEN domain = 'general' THEN 2 ELSE 3 END"
        if sec_packs
        else "CASE WHEN domain = ? THEN 0 WHEN domain = 'general' THEN 1 ELSE 2 END"
    )
    proj_domains = [d for d in [domain_pack, *sec_packs] if d and d not in {"general", "all", "auto"}]
    proj_dom_sql = ",".join("?" for _ in proj_domains) if proj_domains else ""
    enabled_clause = (
        f"(enabled = 1 OR domain IN ({proj_dom_sql}))" if proj_domains else "enabled = 1"
    )
    for name in preferred_names:
        rank_params: list[Any] = [*proj_domains, name, f"%{name}%", name, domain_pack, *sec_packs]
        cur = await conn.execute(
            f"""
            SELECT id, name, description, domain, phase, category, rigidity,
                   origin, source_repo, license, audit_status, precedence
            FROM skills
            WHERE {enabled_clause} AND audit_status != 'quarantined'
              AND (LOWER(name) = LOWER(?) OR LOWER(name) LIKE LOWER(?))
            ORDER BY CASE WHEN LOWER(name) = LOWER(?) THEN 0 ELSE 1 END,
                     {domain_rank_sql},
                     precedence DESC
            LIMIT 1
            """,
            rank_params,
        )
        row = await cur.fetchone()
        await cur.close()
        if row and row["id"] not in seen:
            seen.add(row["id"])
            found.append(dict(row))
    if len(found) < limit:
        search_domains: list[str | None] = [domain_pack, *sec_packs]
        for dom in search_domains:
            extra = await skills_search(
                conn,
                query=phase.replace("_", " "),
                domain=dom,
                phase=phase,
                limit=min(100, max(limit * 3, 15)),
            )
            for ex in extra:
                if ex["id"] not in seen and ex.get("category") != "persona":
                    seen.add(ex["id"])
                    found.append(ex)
                if len(found) >= limit:
                    break
            if len(found) >= limit:
                break
    if len(found) < limit and project_context.strip():
        ctx_extra = await skills_search(
            conn,
            query=project_context.strip()[:200],
            domain=None,
            phase=phase,
            limit=min(100, max(limit * 3, 15)),
        )
        for ex in ctx_extra:
            if ex["id"] not in seen and ex.get("category") != "persona":
                seen.add(ex["id"])
                found.append(ex)
            if len(found) >= limit:
                break
    if len(found) < limit and domain_pack != "general":
        gen_extra = await skills_search(
            conn,
            query=phase.replace("_", " "),
            domain="general",
            phase=phase,
            limit=min(100, max(limit * 3, 15)),
        )
        for ex in gen_extra:
            if ex["id"] not in seen and ex.get("category") != "persona":
                seen.add(ex["id"])
                found.append(ex)
            if len(found) >= limit:
                break
    results = found[:limit]
    for item in results:
        item["is_core"] = is_core_protected_skill(str(item["id"]))
    return results


def _missing_companion_files(content: str, skill_dir: Path) -> list[str]:
    """List skill-relative files that ``content`` mentions but this install does not include."""
    mentioned = dict.fromkeys(_COMPANION_FILE_RE.findall(content))
    return [rel for rel in mentioned if ".." not in rel and not (skill_dir / rel).exists()]


async def skills_load(
    conn: aiosqlite.Connection,
    *,
    skill_id: str,
    allowed_roots: list[Path],
    asset_root: Path | None = None,
    section: str | None = None,
    max_chars: int = DEFAULT_MAX_CHARS,
    preferred_domain: str | None = None,
) -> dict[str, Any]:
    cur = await conn.execute("SELECT * FROM skills WHERE id = ?", (skill_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        clean_q = (skill_id or "").strip()
        if clean_q:
            pref = (preferred_domain or "").strip().lower()
            esc_q = clean_q.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            cur_fb = await conn.execute(
                """
                SELECT * FROM skills
                WHERE LOWER(name) = LOWER(?)
                   OR LOWER(id) = LOWER(?)
                   OR LOWER(id) LIKE '%:' || ? ESCAPE '\\'
                ORDER BY
                    CASE WHEN audit_status != 'quarantined' THEN 0 ELSE 1 END,
                    CASE WHEN enabled = 1 THEN 0 ELSE 1 END,
                    CASE WHEN ? != '' AND LOWER(domain) = ? THEN 0 ELSE 1 END,
                    CASE WHEN LOWER(id) = LOWER(?) THEN 0 WHEN LOWER(name) = LOWER(?) THEN 1 ELSE 2 END,
                    precedence DESC
                LIMIT 1
                """,
                (clean_q, clean_q, esc_q, pref, pref, clean_q, clean_q),
            )
            row = await cur_fb.fetchone()
            await cur_fb.close()
    if row is None:
        suggestions: list[str] = []
        clean_q = (skill_id or "").strip().lower()
        if clean_q:
            tok = clean_q.split(":")[-1].strip()
            if tok:
                esc_tok = tok.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                cur_sug = await conn.execute(
                    """
                    SELECT id FROM skills
                    WHERE audit_status != 'quarantined'
                      AND (LOWER(id) LIKE ? ESCAPE '\\' OR LOWER(name) LIKE ? ESCAPE '\\')
                    ORDER BY enabled DESC, precedence DESC
                    LIMIT 5
                    """,
                    (f"%{esc_tok}%", f"%{esc_tok}%"),
                )
                suggestions = [str(r["id"]) for r in await cur_sug.fetchall()]
                await cur_sug.close()
        hint = f" Closest matches: {suggestions}." if suggestions else " Use studio__skills_search to find exact skill IDs."
        raise KeyError(f"Skill not found: {skill_id!r}.{hint}")
    if row["audit_status"] == "quarantined":
        raise PermissionError(
            f"SKILL_QUARANTINED: Skill {skill_id!r} failed security audit and cannot be loaded."
        )
    fp = resolve_skill_file_path(row["file_path"], asset_root=asset_root)
    if not any(fp.is_relative_to(r.expanduser().resolve()) for r in allowed_roots):
        raise PermissionError(f"Skill path escapes allowed roots: {fp}")
    if not fp.exists():
        raise FileNotFoundError(f"Skill file missing on disk: {fp}")

    raw = fp.read_text(encoding="utf-8", errors="replace")
    _, body = _parse_frontmatter(raw)
    selected = _extract_section(body, section) if section else body
    bounded_max = max(500, min(24000, max_chars))
    truncated = len(selected) > bounded_max
    content = selected[:bounded_max]
    result: dict[str, Any] = {
        "id": row["id"],
        "name": row["name"],
        "rigidity": row["rigidity"],
        "origin": row["origin"],
        "language": row["language"] if "language" in row.keys() else "en",
        "enabled": bool(row["enabled"]) if "enabled" in row.keys() else True,
        "is_core": is_core_protected_skill(str(row["id"])),
        "audit_status": row["audit_status"],
        "license": row["license"],
        "section": section,
        "truncated": truncated,
        "content": content,
    }
    upstream_repo = _UPSTREAM_SKILL_REPOS.get(str(row["source_repo"] or ""))
    missing = _missing_companion_files(content, fp.parent) if upstream_repo else []
    if missing:
        result["missing_companion_files"] = missing
        result["companion_note"] = (
            "This skill mentions files that are not included with OpenResearchStudio. Do not claim to "
            "have read or run them, and do not guess their contents. Follow the written instructions "
            f"with the tools you have, or tell the user what is missing. Source: https://github.com/{upstream_repo}"
        )
    return result
