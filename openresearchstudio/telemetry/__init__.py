"""Closed-vocabulary, privacy-preserving app-usage telemetry for OpenResearchStudio."""

from __future__ import annotations

from openresearchstudio.telemetry.service import TelemetryService, app_version_code
from openresearchstudio.telemetry.vocab import (
    FEEDBACK_CATEGORIES,
    POLICY_VERSION,
    PRODUCT_SLUG,
    SCHEMA_VERSION,
    UI_FEEDBACK_REASONS,
    UI_FEEDBACK_SENTIMENTS,
    UI_FEEDBACK_SURFACES,
    build_vocab_dict,
    detect_platform,
    normalize_autonomy_mode,
    normalize_client_family,
    normalize_domain_pack,
    normalize_gate_id,
    normalize_phase,
    render_canonical_vocab,
    schema_summary,
    validate_event,
)

__all__ = [
    "FEEDBACK_CATEGORIES",
    "POLICY_VERSION",
    "PRODUCT_SLUG",
    "SCHEMA_VERSION",
    "TelemetryService",
    "UI_FEEDBACK_REASONS",
    "UI_FEEDBACK_SENTIMENTS",
    "UI_FEEDBACK_SURFACES",
    "app_version_code",
    "build_vocab_dict",
    "detect_platform",
    "normalize_autonomy_mode",
    "normalize_client_family",
    "normalize_domain_pack",
    "normalize_gate_id",
    "normalize_phase",
    "render_canonical_vocab",
    "schema_summary",
    "validate_event",
]
