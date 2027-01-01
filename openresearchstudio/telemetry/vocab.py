"""Canonical closed-vocabulary schema and strict validator for OpenResearchStudio telemetry.

Every event property is strictly a boolean, a bounded integer count, or a member
of a fixed closed word list. Free-text strings and regex patterns are forbidden.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

PRODUCT_SLUG = "openresearchstudio"
SCHEMA_VERSION = 1
POLICY_VERSION = 1
GENERATED_FROM = "openresearchstudio-v2"
VOCAB_PATH = Path(__file__).resolve().parent / "schema-1" / "vocab.v2.json"

PLATFORMS: tuple[str, ...] = ("linux", "macos", "windows")

DOMAIN_PACK_WORDS: tuple[str, ...] = (
    "biology-and-life-sciences",
    "biomedical-engineering",
    "chemistry-and-materials",
    "computer-science-ai",
    "earth-climate-and-environment",
    "economics-and-finance",
    "humanities-law-and-interdisciplinary",
    "mathematics",
    "neuroscience-and-psychology",
    "other",
    "physics-and-engineering",
    "social-sciences-and-policy",
    "statistics-and-data-science",
)

DOMAIN_WITH_NONE_WORDS: tuple[str, ...] = tuple(
    sorted((*DOMAIN_PACK_WORDS, "none"))
)

PHASE_WORDS: tuple[str, ...] = (
    "data_discovery",
    "drafting",
    "full_analysis",
    "gap_hypothesis",
    "init",
    "journal_match",
    "lit_review",
    "live_data_collection",
    "other",
    "peer_review",
    "study_and_protocol_design",
    "submission_bundle",
)

GATE_WORDS: tuple[str, ...] = (
    "gate_1",
    "gate_2",
    "gate_3",
    "gate_4",
    "gate_5",
    "other",
)

CLIENT_FAMILY_WORDS: tuple[str, ...] = (
    "antigravity",
    "claude_code",
    "claude_desktop",
    "codex",
    "cursor",
    "gemini_cli",
    "opencode",
    "other",
)

AUTONOMY_WORDS: tuple[str, ...] = (
    "autopilot_to_submission",
    "delegated_gates",
    "other",
    "supervised",
)

ENDPOINT_INTEREST_TIERS: tuple[str, ...] = ("hipaa_baa", "standard", "zdr")

UI_FEEDBACK_SURFACES: tuple[str, ...] = (
    "files_viewer",
    "knowledge_graph",
    "literature_map",
    "other",
    "pipeline_gates",
    "projects_home",
    "second_brain",
    "setup_wizard",
    "submission_bundle",
)

UI_FEEDBACK_SENTIMENTS: tuple[str, ...] = ("down", "up")

UI_FEEDBACK_REASONS: tuple[str, ...] = (
    "bug",
    "clear",
    "confusing",
    "helpful",
    "missing_feature",
    "slow",
)

FEEDBACK_CATEGORIES: tuple[str, ...] = (
    "bug",
    "feature_request",
    "other",
    "praise",
    "ux",
)


def _words(values: tuple[str, ...] | list[str], *, optional: bool = False) -> dict[str, Any]:
    return {
        "optional": optional,
        "vocab": {
            "kind": "words",
            "words": sorted(set(values)),
        },
    }


def _bool(*, optional: bool = False) -> dict[str, Any]:
    return {"optional": optional, "vocab": {"kind": "bool"}}


def _count(min_val: int, max_val: int, *, optional: bool = False) -> dict[str, Any]:
    return {
        "optional": optional,
        "vocab": {"kind": "count", "max": max_val, "min": min_val},
    }


def _with_platform(props: dict[str, Any]) -> dict[str, Any]:
    merged = {"platform": _words(PLATFORMS), **props}
    return {key: merged[key] for key in sorted(merged)}


def build_vocab_dict() -> dict[str, Any]:
    """Return the canonical schema-1 vocabulary dictionary."""
    events: dict[str, dict[str, Any]] = {
        "app_error": {
            "props": _with_platform(
                {
                    "component": _words(
                        ("api", "db", "mcp", "startup", "studio", "upstream")
                    ),
                    "error_kind": _words(
                        (
                            "auth",
                            "io",
                            "migration",
                            "network",
                            "permission",
                            "timeout",
                            "unexpected",
                            "validation",
                        )
                    ),
                }
            )
        },
        "app_start": {
            "props": _with_platform(
                {
                    "bind_scope": _words(("lan_tailnet", "loopback")),
                    "has_projects": _bool(),
                    "runtime": _words(("container", "source", "wheel")),
                }
            )
        },
        "consent": {
            "props": _with_platform(
                {
                    "policy_version": _count(1, 999),
                    "surface": _words(("first_run", "settings")),
                    "terms": _words(("accepted",)),
                    "usage_data": _words(("accepted", "declined")),
                }
            )
        },
        "dataset_registered": {
            "props": _with_platform(
                {
                    "source": _words(("local_link", "open_download", "upload")),
                    "tier": _words(("deidentified", "public", "restricted_phi")),
                }
            )
        },
        "endpoint_interest_requested": {
            "props": _with_platform(
                {
                    "primary_domain": _words(DOMAIN_WITH_NONE_WORDS),
                    "tier": _words(ENDPOINT_INTEREST_TIERS),
                }
            )
        },
        "feature_used": {
            "props": _with_platform(
                {
                    "feature": _words(
                        (
                            "auditor_run",
                            "dual_pub_export",
                            "journal_match",
                            "lit_search",
                            "paywall_resolve",
                            "pilot_run",
                            "second_brain_write",
                            "upstream_mcp_add",
                        )
                    ),
                }
            )
        },
        "gate_decided": {
            "props": _with_platform(
                {
                    "decision": _words(
                        ("approved", "bypassed", "rejected", "revision_requested")
                    ),
                    "gate_id": _words(GATE_WORDS),
                }
            )
        },
        "mcp_session_active": {
            "props": _with_platform(
                {
                    "client_family": _words(CLIENT_FAMILY_WORDS),
                    "transport": _words(("local", "remote")),
                }
            )
        },
        "phase_advanced": {
            "props": _with_platform(
                {
                    "from_phase": _words(PHASE_WORDS),
                    "to_phase": _words(PHASE_WORDS),
                }
            )
        },
        "project_created": {
            "props": _with_platform(
                {
                    "autonomy_mode": _words(AUTONOMY_WORDS),
                    "domain_pack": _words(DOMAIN_PACK_WORDS),
                }
            )
        },
        "setting_changed": {
            "props": _with_platform(
                {
                    "key": _words(
                        ("domain_packs", "model_preset", "remote_exec", "telemetry")
                    ),
                    "value": _words(
                        ("byok", "changed", "disabled", "enabled", "local_ollama")
                    ),
                }
            )
        },
        "setup_step": {
            "props": _with_platform(
                {
                    "action": _words(("completed", "shown", "skipped")),
                    "step": _words(
                        (
                            "complete",
                            "connect_agent",
                            "fields",
                            "network",
                            "readiness",
                            "terms",
                        )
                    ),
                }
            )
        },
        "ui_feedback": {
            "props": _with_platform(
                {
                    "reason": _words(UI_FEEDBACK_REASONS, optional=True),
                    "sentiment": _words(UI_FEEDBACK_SENTIMENTS),
                    "surface": _words(UI_FEEDBACK_SURFACES),
                }
            )
        },
    }
    return {
        "app_version_code": 2,
        "events": {key: events[key] for key in sorted(events)},
        "generated_from": GENERATED_FROM,
        "product": PRODUCT_SLUG,
        "schema": SCHEMA_VERSION,
    }


def render_canonical_vocab() -> str:
    """Serialize the canonical vocabulary byte-for-byte (sorted keys, trailing newline)."""
    return json.dumps(build_vocab_dict(), sort_keys=True, indent=2) + "\n"


VOCAB: dict[str, Any] = build_vocab_dict()
EVENT_SPECS: dict[str, dict[str, Any]] = VOCAB["events"]


def _check_prop_value(spec: dict[str, Any], value: Any) -> str | None:
    vocab = spec["vocab"]
    kind = vocab["kind"]
    if kind == "bool":
        return None if type(value) is bool else "prop_type"
    if kind == "count":
        if type(value) is not int:
            return "prop_type"
        return None if vocab["min"] <= value <= vocab["max"] else "prop_vocab"
    if kind == "words":
        if type(value) is not str:
            return "prop_type"
        return None if value in vocab["words"] else "prop_vocab"
    return "prop_type"


def validate_event(name: str, props: dict[str, Any]) -> tuple[bool, str | None]:
    """Validate an event name and properties strictly against schema-1."""
    if not isinstance(name, str) or name not in EVENT_SPECS:
        return False, "event_unknown"
    if not isinstance(props, dict):
        return False, "prop_type"
    spec_props = EVENT_SPECS[name]["props"]
    for key in props:
        if key not in spec_props:
            return False, f"prop_unknown:{key}"
    for key, spec in spec_props.items():
        if key not in props:
            if not spec["optional"]:
                return False, f"prop_missing:{key}"
            continue
        err = _check_prop_value(spec, props[key])
        if err is not None:
            return False, f"{err}:{key}"
    return True, None


def detect_platform(platform_str: str | None = None) -> str:
    """Map Python platform identifier to closed telemetry platform enum."""
    raw = (platform_str if platform_str is not None else sys.platform).lower()
    if raw.startswith("darwin") or raw == "macos":
        return "macos"
    if raw.startswith("win"):
        return "windows"
    return "linux"


def normalize_domain_pack(raw: str | None, *, allow_none: bool = False) -> str:
    """Normalize a domain pack slug into the closed vocabulary."""
    val = (raw or "").strip().lower()
    if not val:
        return "none" if allow_none else "other"
    if val in DOMAIN_PACK_WORDS:
        return val
    return "other"


def normalize_phase(raw: str | None) -> str:
    val = (raw or "").strip().lower()
    return val if val in PHASE_WORDS else "other"


def normalize_gate_id(raw: str | None) -> str:
    val = (raw or "").strip().lower()
    if val in GATE_WORDS:
        return val
    if val.startswith("gate_1"):
        return "gate_1"
    if val.startswith("gate_2"):
        return "gate_2"
    if val.startswith("gate_3"):
        return "gate_3"
    if val.startswith("gate_4"):
        return "gate_4"
    if val.startswith("gate_5"):
        return "gate_5"
    return "other"


def normalize_autonomy_mode(raw: str | None) -> str:
    val = (raw or "").strip().lower()
    return val if val in AUTONOMY_WORDS else "other"


def normalize_client_family(raw: str | None) -> str:
    """Map an agent slug/user-agent label to a closed coding-harness family enum."""
    val = (raw or "").strip().lower()
    if not val:
        return "other"
    if "antigravity" in val or val == "agy":
        return "antigravity"
    if "claude-desktop" in val or "claude_desktop" in val or "desktop" in val and "claude" in val:
        return "claude_desktop"
    if "claude" in val:
        return "claude_code"
    if "codex" in val:
        return "codex"
    if "cursor" in val:
        return "cursor"
    if "gemini" in val:
        return "gemini_cli"
    if "opencode" in val:
        return "opencode"
    return "other"


def schema_summary() -> list[dict[str, Any]]:
    """Return a JSON-serializable summary of every allowed event and property for the UI."""
    rows: list[dict[str, Any]] = []
    for name, spec in sorted(EVENT_SPECS.items()):
        props_list: list[dict[str, Any]] = []
        for key, prop in sorted(spec["props"].items()):
            vocab = prop["vocab"]
            entry: dict[str, Any] = {
                "name": key,
                "optional": bool(prop["optional"]),
                "kind": vocab["kind"],
            }
            if vocab["kind"] == "words":
                entry["allowed_values"] = list(vocab["words"])
            elif vocab["kind"] == "count":
                entry["min"] = vocab["min"]
                entry["max"] = vocab["max"]
            props_list.append(entry)
        rows.append({"event": name, "props": props_list})
    return rows
