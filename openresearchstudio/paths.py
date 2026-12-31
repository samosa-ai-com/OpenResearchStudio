"""Portable package-data and relative asset path resolution for OpenResearchStudio."""

from __future__ import annotations

from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
PACKAGE_DATA_DIR = PACKAGE_DIR / "_data"
SOURCE_REPO_ROOT = PACKAGE_DIR.parent


def resolve_asset_root() -> Path:
    """Return the root directory containing ``domain_packs/``, ``skill_index/``, and ``bundled_skills/``.

    Prefers wheel-bundled data under ``openresearchstudio/_data`` when installed,
    and falls back to the source repository root in editable/checkout runs.
    """
    if (PACKAGE_DATA_DIR / "domain_packs").is_dir():
        return PACKAGE_DATA_DIR
    if (SOURCE_REPO_ROOT / "domain_packs").is_dir():
        return SOURCE_REPO_ROOT
    return PACKAGE_DATA_DIR


def resolve_domain_packs_dir() -> Path:
    return resolve_asset_root() / "domain_packs"


def resolve_skill_catalog_path() -> Path:
    return resolve_asset_root() / "skill_index" / "catalog.json"


def resolve_bundled_skills_dir() -> Path:
    return resolve_asset_root() / "bundled_skills"


def resolve_ui_dist_dir() -> Path:
    return PACKAGE_DIR / "ui_dist"


def resolve_skill_file_path(stored_path: str | Path, *, asset_root: Path | None = None) -> Path:
    """Resolve a stored skill path (relative POSIX or legacy absolute) to an absolute Path."""
    raw = str(stored_path).strip()
    candidate = Path(raw)
    if candidate.is_absolute():
        return candidate.resolve()
    root = resolve_asset_root() if asset_root is None else asset_root.resolve()
    normalized = raw.replace("\\", "/")
    return (root / normalized).resolve()


def default_skill_allowed_roots(
    data_dir: Path,
    *,
    domain_packs_dir: Path | None = None,
) -> list[Path]:
    """Return canonical allowed root directories for ``skills_load``."""
    asset_root = (
        domain_packs_dir.resolve().parent
        if domain_packs_dir is not None
        else resolve_asset_root()
    )
    roots = [
        asset_root / "domain_packs",
        asset_root / "bundled_skills",
        data_dir / "custom_skills",
        data_dir / "projects",
    ]
    # Also permit repo-level dev checkout when tests pass a non-standard domain_packs_dir
    if asset_root != SOURCE_REPO_ROOT and (SOURCE_REPO_ROOT / "bundled_skills").is_dir():
        roots.append(SOURCE_REPO_ROOT / "bundled_skills")
    dev_refs = SOURCE_REPO_ROOT / "references" / "skills-libraries"
    if dev_refs.is_dir():
        roots.append(dev_refs)
    return roots


__all__ = [
    "PACKAGE_DATA_DIR",
    "PACKAGE_DIR",
    "SOURCE_REPO_ROOT",
    "default_skill_allowed_roots",
    "resolve_asset_root",
    "resolve_bundled_skills_dir",
    "resolve_domain_packs_dir",
    "resolve_skill_catalog_path",
    "resolve_skill_file_path",
    "resolve_ui_dist_dir",
]
