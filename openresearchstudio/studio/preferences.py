"""Persistent Studio preferences backed by `studio_preferences` SQLite table."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import aiosqlite

from openresearchstudio.studio.air_presets import (
    ALLOWED_AIR_INTEREST_TIERS,
    COMING_SOON_PRESET_IDS,
)

DEFAULT_ENABLED_DOMAIN_PACKS: tuple[str, ...] = (
    "biomedical-engineering",
    "mathematics",
    "computer-science-ai",
)

# Cross-domain curated OpenResearchStudio skills that stay active regardless of field toggles
UNIVERSAL_ORS_SKILL_IDS: tuple[str, ...] = (
    "ors:author-voice-and-minimal-edit",
    "ors:baseline-comparison-and-replication",
    "ors:comprehensive-literature-review",
    "ors:dataset-independent-verification",
    "ors:journal-template-migration",
    "ors:method-and-parameter-justification",
    "ors:visual-research-briefs",
)

VALID_PROJECTS_LAYOUTS: frozenset[str] = frozenset({"cards", "table", "split", "board", "grid"})

VALID_HOME_WIDGETS_PLACEMENTS: frozenset[str] = frozenset({"top", "slim", "rail", "hidden"})

DEFAULT_HOME_DASHBOARD: dict[str, Any] = {
    "widgets_placement": "rail",
    "show_waiting": True,
    "show_activity": True,
    "show_host_budget": True,
    "compact_header": False,
    "custom_override": False,
}

_HOME_DASHBOARD_BOOL_KEYS: tuple[str, ...] = (
    "show_waiting",
    "show_activity",
    "show_host_budget",
    "compact_header",
    "custom_override",
)
_ALLOWED_HOME_DASHBOARD_KEYS: frozenset[str] = frozenset(
    {"widgets_placement", *_HOME_DASHBOARD_BOOL_KEYS}
)


def _normalize_home_dashboard(
    val: Any,
    *,
    strict: bool,
    base: dict[str, Any] | None = None,
) -> dict[str, Any]:
    fallback = dict(base) if isinstance(base, dict) else dict(DEFAULT_HOME_DASHBOARD)
    if not isinstance(val, dict):
        if strict:
            raise ValueError("home_dashboard must be an object")
        return fallback
    if strict:
        unknown_keys = set(val.keys()) - _ALLOWED_HOME_DASHBOARD_KEYS
        if unknown_keys:
            raise ValueError(f"Unsupported home_dashboard keys: {sorted(unknown_keys)}")
    result = dict(fallback)
    if "widgets_placement" in val:
        raw_placement = val["widgets_placement"]
        if isinstance(raw_placement, str) and raw_placement.strip().lower() in VALID_HOME_WIDGETS_PLACEMENTS:
            result["widgets_placement"] = raw_placement.strip().lower()
        elif strict:
            raise ValueError(
                f"home_dashboard.widgets_placement must be one of {sorted(VALID_HOME_WIDGETS_PLACEMENTS)}"
            )
    for bkey in _HOME_DASHBOARD_BOOL_KEYS:
        if bkey in val:
            if isinstance(val[bkey], bool):
                result[bkey] = val[bkey]
            elif strict:
                raise ValueError(f"home_dashboard.{bkey} must be a boolean")
    return result

DEFAULT_STUDIO_PREFERENCES: dict[str, Any] = {
    "active_model_preset": "byok",
    "preset_base_urls": {},
    "include_non_english_skills": False,
    "default_domain_pack": "biomedical-engineering",
    "enabled_domain_packs": list(DEFAULT_ENABLED_DOMAIN_PACKS),
    "fields_onboarding_completed": False,
    "default_mcps_seeded": False,
    "allow_remote_job_exec": False,
    "allowed_data_roots": [],
    "projects_layout": "cards",
    "home_dashboard": dict(DEFAULT_HOME_DASHBOARD),
    "telemetry_enabled": True,
    "telemetry_terms_accepted": False,
    "telemetry_terms_version": 0,
    "telemetry_terms_accepted_at": None,
    "requested_air_tiers": [],
}

ALLOWED_PREFERENCE_KEYS = frozenset(DEFAULT_STUDIO_PREFERENCES.keys())


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def get_studio_preferences(conn: aiosqlite.Connection) -> dict[str, Any]:
    """Return merged Studio preferences with defaults for unset keys."""
    prefs: dict[str, Any] = {
        "active_model_preset": DEFAULT_STUDIO_PREFERENCES["active_model_preset"],
        "preset_base_urls": {},
        "include_non_english_skills": DEFAULT_STUDIO_PREFERENCES["include_non_english_skills"],
        "default_domain_pack": DEFAULT_STUDIO_PREFERENCES["default_domain_pack"],
        "enabled_domain_packs": list(DEFAULT_ENABLED_DOMAIN_PACKS),
        "fields_onboarding_completed": DEFAULT_STUDIO_PREFERENCES["fields_onboarding_completed"],
        "default_mcps_seeded": DEFAULT_STUDIO_PREFERENCES["default_mcps_seeded"],
        "allow_remote_job_exec": DEFAULT_STUDIO_PREFERENCES["allow_remote_job_exec"],
        "allowed_data_roots": [],
        "projects_layout": DEFAULT_STUDIO_PREFERENCES["projects_layout"],
        "home_dashboard": dict(DEFAULT_HOME_DASHBOARD),
        "telemetry_enabled": DEFAULT_STUDIO_PREFERENCES["telemetry_enabled"],
        "telemetry_terms_accepted": DEFAULT_STUDIO_PREFERENCES["telemetry_terms_accepted"],
        "telemetry_terms_version": DEFAULT_STUDIO_PREFERENCES["telemetry_terms_version"],
        "telemetry_terms_accepted_at": DEFAULT_STUDIO_PREFERENCES["telemetry_terms_accepted_at"],
        "requested_air_tiers": [],
    }
    cur = await conn.execute("SELECT key, value_json FROM studio_preferences")
    try:
        rows = await cur.fetchall()
    finally:
        await cur.close()
    for row in rows:
        key = str(row["key"])
        if key not in ALLOWED_PREFERENCE_KEYS:
            continue
        try:
            prefs[key] = json.loads(row["value_json"])
        except json.JSONDecodeError:
            continue
    if not isinstance(prefs["preset_base_urls"], dict):
        prefs["preset_base_urls"] = {}
    prefs["include_non_english_skills"] = bool(prefs["include_non_english_skills"])
    prefs["fields_onboarding_completed"] = bool(prefs["fields_onboarding_completed"])
    prefs["default_mcps_seeded"] = bool(prefs["default_mcps_seeded"])
    prefs["allow_remote_job_exec"] = bool(prefs["allow_remote_job_exec"])
    prefs["telemetry_enabled"] = bool(prefs["telemetry_enabled"])
    prefs["telemetry_terms_accepted"] = bool(prefs["telemetry_terms_accepted"])
    try:
        prefs["telemetry_terms_version"] = max(0, int(prefs["telemetry_terms_version"] or 0))
    except (TypeError, ValueError):
        prefs["telemetry_terms_version"] = 0
    raw_accepted_at = prefs.get("telemetry_terms_accepted_at")
    prefs["telemetry_terms_accepted_at"] = (
        raw_accepted_at.strip()
        if isinstance(raw_accepted_at, str) and raw_accepted_at.strip()
        else None
    )
    if not isinstance(prefs["requested_air_tiers"], list):
        prefs["requested_air_tiers"] = []
    else:
        seen_tiers: set[str] = set()
        clean_tiers: list[str] = []
        for t in prefs["requested_air_tiers"]:
            if isinstance(t, str) and t.strip() in ALLOWED_AIR_INTEREST_TIERS and t.strip() not in seen_tiers:
                seen_tiers.add(t.strip())
                clean_tiers.append(t.strip())
        prefs["requested_air_tiers"] = clean_tiers
    if str(prefs.get("active_model_preset") or "") in COMING_SOON_PRESET_IDS:
        prefs["active_model_preset"] = "byok"
    if not isinstance(prefs["enabled_domain_packs"], list):
        prefs["enabled_domain_packs"] = list(DEFAULT_ENABLED_DOMAIN_PACKS)
    else:
        seen_dp: set[str] = set()
        clean_dp: list[str] = []
        for item in prefs["enabled_domain_packs"]:
            if not isinstance(item, str):
                continue
            pid = item.strip()
            if not pid or pid.lower() in {"general", "all", "auto", "*"} or pid in seen_dp:
                continue
            seen_dp.add(pid)
            clean_dp.append(pid)
        prefs["enabled_domain_packs"] = clean_dp
    if not isinstance(prefs["allowed_data_roots"], list):
        prefs["allowed_data_roots"] = []
    else:
        prefs["allowed_data_roots"] = [
            str(p).strip() for p in prefs["allowed_data_roots"] if isinstance(p, str) and p.strip()
        ]
    layout_val = str(prefs.get("projects_layout") or "").strip().lower()
    prefs["projects_layout"] = layout_val if layout_val in VALID_PROJECTS_LAYOUTS else "cards"
    prefs["home_dashboard"] = _normalize_home_dashboard(prefs.get("home_dashboard"), strict=False)
    return prefs


async def update_studio_preferences(
    conn: aiosqlite.Connection,
    updates: dict[str, Any],
) -> dict[str, Any]:
    """Validate and persist updates to `studio_preferences`.

    When `include_non_english_skills` changes, immediately updates `skills.enabled`
    for all non-English skills that do not have an explicit row in `skill_preferences`.
    """
    unknown = set(updates.keys()) - ALLOWED_PREFERENCE_KEYS
    if unknown:
        raise ValueError(f"Unsupported studio preference keys: {sorted(unknown)}")

    now = _utc_now_iso()
    non_english_changed: bool | None = None
    enabled_packs_changed: list[str] | None = None

    for key, val in updates.items():
        if key == "active_model_preset":
            if not isinstance(val, str) or not val.strip():
                raise ValueError("active_model_preset must be a non-empty string")
            candidate_preset = val.strip()
            if candidate_preset in COMING_SOON_PRESET_IDS:
                raise ValueError(
                    f"Model preset '{candidate_preset}' is coming soon and cannot be activated yet."
                )
            clean_val: Any = candidate_preset
        elif key == "default_domain_pack":
            if not isinstance(val, str) or not val.strip():
                raise ValueError("default_domain_pack must be a non-empty string")
            clean_val = val.strip()
        elif key == "enabled_domain_packs":
            if not isinstance(val, list) or not all(isinstance(item, str) for item in val):
                raise ValueError("enabled_domain_packs must be a list of domain pack ID strings")
            seen_dp: set[str] = set()
            clean_dp: list[str] = []
            for item in val:
                pid = item.strip()
                if not pid or pid.lower() in {"general", "all", "auto", "*"} or pid in seen_dp:
                    continue
                seen_dp.add(pid)
                clean_dp.append(pid)
            clean_val = clean_dp
            enabled_packs_changed = clean_dp
        elif key == "fields_onboarding_completed":
            if not isinstance(val, bool):
                raise ValueError("fields_onboarding_completed must be a boolean")
            clean_val = val
        elif key == "include_non_english_skills":
            if not isinstance(val, bool):
                raise ValueError("include_non_english_skills must be a boolean")
            clean_val = val
            non_english_changed = val
        elif key == "default_mcps_seeded":
            if not isinstance(val, bool):
                raise ValueError("default_mcps_seeded must be a boolean")
            clean_val = val
        elif key == "allow_remote_job_exec":
            if not isinstance(val, bool):
                raise ValueError("allow_remote_job_exec must be a boolean")
            clean_val = val
        elif key == "telemetry_enabled":
            if not isinstance(val, bool):
                raise ValueError("telemetry_enabled must be a boolean")
            clean_val = val
        elif key == "telemetry_terms_accepted":
            if not isinstance(val, bool):
                raise ValueError("telemetry_terms_accepted must be a boolean")
            clean_val = val
        elif key == "telemetry_terms_version":
            if isinstance(val, bool) or not isinstance(val, int) or val < 0:
                raise ValueError("telemetry_terms_version must be a non-negative integer")
            clean_val = val
        elif key == "telemetry_terms_accepted_at":
            if val is None:
                clean_val = None
            elif isinstance(val, str) and val.strip():
                clean_val = val.strip()
            else:
                raise ValueError("telemetry_terms_accepted_at must be an ISO timestamp string or null")
        elif key == "requested_air_tiers":
            if not isinstance(val, list) or not all(isinstance(item, str) for item in val):
                raise ValueError("requested_air_tiers must be a list of tier strings")
            seen_t: set[str] = set()
            clean_t: list[str] = []
            for item in val:
                tid = item.strip()
                if tid not in ALLOWED_AIR_INTEREST_TIERS:
                    raise ValueError(f"Unsupported AIR interest tier: {tid!r}")
                if tid not in seen_t:
                    seen_t.add(tid)
                    clean_t.append(tid)
            clean_val = clean_t
        elif key == "allowed_data_roots":
            if not isinstance(val, list) or not all(isinstance(item, str) for item in val):
                raise ValueError("allowed_data_roots must be a list of directory path strings")
            clean_val = [item.strip() for item in val if item.strip()]
        elif key == "projects_layout":
            if not isinstance(val, str) or val.strip().lower() not in VALID_PROJECTS_LAYOUTS:
                raise ValueError(
                    f"projects_layout must be one of {sorted(VALID_PROJECTS_LAYOUTS)}"
                )
            clean_val = val.strip().lower()
        elif key == "home_dashboard":
            cur_hd = await conn.execute(
                "SELECT value_json FROM studio_preferences WHERE key = 'home_dashboard'"
            )
            hd_row = await cur_hd.fetchone()
            await cur_hd.close()
            existing_hd: dict[str, Any] = dict(DEFAULT_HOME_DASHBOARD)
            if hd_row:
                try:
                    existing_hd = _normalize_home_dashboard(
                        json.loads(hd_row["value_json"]),
                        strict=False,
                    )
                except json.JSONDecodeError:
                    existing_hd = dict(DEFAULT_HOME_DASHBOARD)
            clean_val = _normalize_home_dashboard(val, strict=True, base=existing_hd)
        elif key == "preset_base_urls":
            if not isinstance(val, dict):
                raise ValueError("preset_base_urls must be an object mapping preset_id -> base_url")
            clean_map: dict[str, str] = {}
            for pk, pv in val.items():
                if not isinstance(pk, str) or not isinstance(pv, str):
                    raise ValueError("preset_base_urls entries must be string -> string")
                clean_map[pk.strip()] = pv.strip()
            clean_val = clean_map
        else:
            continue

        await conn.execute(
            """
            INSERT INTO studio_preferences (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at
            """,
            (key, json.dumps(clean_val), now),
        )

    if enabled_packs_changed is not None:
        cur_p = await conn.execute("SELECT value_json FROM studio_preferences WHERE key = 'include_non_english_skills'")
        p_row = await cur_p.fetchone()
        await cur_p.close()
        include_non_en = bool(json.loads(p_row["value_json"])) if p_row else False

        uni_ph = ",".join("?" for _ in UNIVERSAL_ORS_SKILL_IDS)
        lang_sql = "" if include_non_en else "AND language = 'en'"
        if enabled_packs_changed:
            en_ph = ",".join("?" for _ in enabled_packs_changed)
            # Enable skills in newly active packs (unless quarantined or explicitly overridden)
            await conn.execute(
                f"""
                UPDATE skills
                SET enabled = 1, updated_at = ?
                WHERE domain IN ({en_ph})
                  AND audit_status != 'quarantined'
                  AND origin NOT IN ('lab_overlay', 'project_overlay')
                  AND id NOT IN (SELECT skill_id FROM skill_preferences)
                  {lang_sql}
                """,
                [now, *enabled_packs_changed],
            )
            # Disable subject-pack skills NOT in enabled_domain_packs
            await conn.execute(
                f"""
                UPDATE skills
                SET enabled = 0, updated_at = ?
                WHERE domain NOT IN ({en_ph}, 'general', 'lab', 'project')
                  AND origin NOT IN ('lab_overlay', 'project_overlay')
                  AND id NOT IN ({uni_ph})
                  AND id NOT IN (SELECT skill_id FROM skill_preferences)
                """,
                [now, *enabled_packs_changed, *UNIVERSAL_ORS_SKILL_IDS],
            )
        else:
            await conn.execute(
                f"""
                UPDATE skills
                SET enabled = 0, updated_at = ?
                WHERE domain NOT IN ('general', 'lab', 'project')
                  AND origin NOT IN ('lab_overlay', 'project_overlay')
                  AND id NOT IN ({uni_ph})
                  AND id NOT IN (SELECT skill_id FROM skill_preferences)
                """,
                [now, *UNIVERSAL_ORS_SKILL_IDS],
            )

    if non_english_changed is not None:
        if non_english_changed:
            if enabled_packs_changed is not None:
                active_packs = list(enabled_packs_changed)
            else:
                cur_ep = await conn.execute(
                    "SELECT value_json FROM studio_preferences WHERE key = 'enabled_domain_packs'"
                )
                ep_row = await cur_ep.fetchone()
                await cur_ep.close()
                if ep_row:
                    try:
                        parsed_ep = json.loads(ep_row["value_json"])
                        active_packs = [str(p) for p in parsed_ep] if isinstance(parsed_ep, list) else list(DEFAULT_ENABLED_DOMAIN_PACKS)
                    except json.JSONDecodeError:
                        active_packs = list(DEFAULT_ENABLED_DOMAIN_PACKS)
                else:
                    active_packs = list(DEFAULT_ENABLED_DOMAIN_PACKS)
            allowed_domains = ["general", "lab", "project", *active_packs]
            dom_ph = ",".join("?" for _ in allowed_domains)
            await conn.execute(
                f"""
                UPDATE skills
                SET enabled = 1, updated_at = ?
                WHERE language != 'en'
                  AND audit_status != 'quarantined'
                  AND (domain IN ({dom_ph}) OR origin IN ('lab_overlay', 'project_overlay'))
                  AND id NOT IN (SELECT skill_id FROM skill_preferences)
                """,
                [now, *allowed_domains],
            )
        else:
            uni_ph = ",".join("?" for _ in UNIVERSAL_ORS_SKILL_IDS)
            await conn.execute(
                f"""
                UPDATE skills
                SET enabled = 0, updated_at = ?
                WHERE language != 'en'
                  AND id NOT IN ({uni_ph})
                  AND id NOT IN (SELECT skill_id FROM skill_preferences)
                """,
                [now, *UNIVERSAL_ORS_SKILL_IDS],
            )

    await conn.commit()
    return await get_studio_preferences(conn)
