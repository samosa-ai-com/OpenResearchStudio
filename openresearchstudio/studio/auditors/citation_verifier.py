r"""Deterministic citation verifier checking `\cite{}` and Markdown `[@key]` against `.bib`, SQLite papers, and `verified_*.json`."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.phi_scanner import compute_finding_hash

_CITE_RE = re.compile(r"\\cite[a-zA-Z*]*\{([^}]+)\}")
_MD_CITE_RE = re.compile(r"\[([^\]]*@[A-Za-z0-9_.:-]+[^\]]*)\]")
_MD_KEY_RE = re.compile(r"@([A-Za-z0-9][A-Za-z0-9_.:-]*)")
_BIB_ENTRY_RE = re.compile(r"@\w+\s*\{\s*([^,\s]+)\s*,")
_DOI_RE = re.compile(r"\bdoi\s*=\s*\{([^}]+)\}", re.I)


def extract_citation_keys(text: str, *, include_markdown: bool = True) -> list[str]:
    """Return sorted unique citation keys referenced in LaTeX or Markdown text."""
    keys: set[str] = set()
    for match in _CITE_RE.finditer(text):
        for part in match.group(1).split(","):
            key = part.strip()
            if key:
                keys.add(key)
    if include_markdown:
        for bracket in _MD_CITE_RE.finditer(text):
            for km in _MD_KEY_RE.finditer(bracket.group(1)):
                k = km.group(1).strip()
                if k:
                    keys.add(k)
    return sorted(keys)


def _load_verified_records(
    lit_dir: Path,
    db_papers: list[dict[str, Any]] | None = None,
) -> tuple[set[str], set[str], set[str]]:
    verified_keys: set[str] = set()
    verified_dois: set[str] = set()
    retracted_keys_or_dois: set[str] = set()

    if lit_dir.exists():
        for jf in sorted(lit_dir.glob("verified_*.json")):
            try:
                data = json.loads(jf.read_text(encoding="utf-8"))
            except Exception:
                continue
            items = data if isinstance(data, list) else data.get("papers", data.get("items", []))
            if isinstance(data, dict) and not items:
                items = [{"citation_key": k, **v} for k, v in data.items() if isinstance(v, dict)]
            for item in items:
                if not isinstance(item, dict):
                    continue
                ckey = str(item.get("citation_key") or item.get("key") or "").strip()
                doi = str(item.get("doi") or "").strip().lower()
                retracted = bool(item.get("is_retracted") or item.get("retracted"))
                if ckey:
                    verified_keys.add(ckey)
                if doi:
                    verified_dois.add(doi)
                if retracted:
                    if ckey:
                        retracted_keys_or_dois.add(ckey)
                    if doi:
                        retracted_keys_or_dois.add(doi)

    for p in db_papers or []:
        ckey = str(p.get("citation_key") or "").strip()
        doi = str(p.get("doi") or "").strip().lower()
        retracted = bool(p.get("is_retracted"))
        if ckey:
            verified_keys.add(ckey)
        if doi:
            verified_dois.add(doi)
        if retracted:
            if ckey:
                retracted_keys_or_dois.add(ckey)
            if doi:
                retracted_keys_or_dois.add(doi)

    return verified_keys, verified_dois, retracted_keys_or_dois


def audit_citations(
    project_root: Path,
    *,
    db_papers: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    r"""Verify every `\cite{}` and `[@key]` in `manuscript/**/*.{tex,md}` against `.bib`, SQLite papers & `verified_*.json`."""
    ms_dir = project_root / "manuscript"
    lit_dir = project_root / "literature"
    findings: list[dict[str, Any]] = []

    if not ms_dir.exists():
        return {
            "auditor": "citation_verifier",
            "passed": True,
            "cited_count": 0,
            "findings": [],
            "note": "No manuscript directory present.",
        }

    tex_files = sorted(p for p in ms_dir.rglob("*.tex") if p.is_file() and "template" not in p.relative_to(ms_dir).parts)
    md_files = sorted(p for p in ms_dir.rglob("*.md") if p.is_file() and "template" not in p.relative_to(ms_dir).parts)
    bib_files = sorted(p for p in ms_dir.rglob("*.bib") if p.is_file() and "template" not in p.relative_to(ms_dir).parts)
    if not tex_files and not md_files and not bib_files:
        return {
            "auditor": "citation_verifier",
            "passed": True,
            "cited_count": 0,
            "findings": [],
            "note": "No LaTeX, Markdown, or BibTeX files to audit yet.",
        }

    cited_keys: set[str] = set()
    for tf in tex_files:
        cited_keys.update(extract_citation_keys(tf.read_text(encoding="utf-8", errors="ignore"), include_markdown=False))
    for mf in md_files:
        cited_keys.update(extract_citation_keys(mf.read_text(encoding="utf-8", errors="ignore"), include_markdown=True))

    bib_keys: set[str] = set()
    bib_dois: dict[str, str] = {}
    for bf in bib_files:
        content = bf.read_text(encoding="utf-8", errors="ignore")
        blocks = re.split(r"(?=@\w+\s*\{)", content)
        for blk in blocks:
            em = _BIB_ENTRY_RE.match(blk.strip())
            if not em:
                continue
            key = em.group(1).strip()
            bib_keys.add(key)
            dm = _DOI_RE.search(blk)
            if dm:
                bib_dois[key] = dm.group(1).strip().lower()

    verified_keys, verified_dois, retracted = _load_verified_records(lit_dir, db_papers=db_papers)

    for key in sorted(cited_keys):
        doi = bib_dois.get(key, "")
        if key not in bib_keys and key not in verified_keys:
            findings.append(
                {
                    "kind": "missing_bib_entry",
                    "severity": "high",
                    "citation_key": key,
                    "detail": f"Citation key {key!r} is used in manuscript but missing from .bib and project paper library.",
                    "finding_hash": compute_finding_hash("missing_bib_entry", key),
                }
            )
        if key in retracted or (doi and doi in retracted):
            findings.append(
                {
                    "kind": "retracted_reference",
                    "severity": "high",
                    "citation_key": key,
                    "doi": doi,
                    "detail": f"Citation {key!r} is flagged as RETRACTED.",
                    "finding_hash": compute_finding_hash("retracted_reference", key, doi),
                }
            )
        elif key not in verified_keys and (not doi or doi not in verified_dois):
            findings.append(
                {
                    "kind": "unverified_citation",
                    "severity": "high",
                    "citation_key": key,
                    "doi": doi,
                    "detail": (
                        f"Citation {key!r} is not backed by the project paper library (SQLite) "
                        "or literature/verified_*.json."
                    ),
                    "finding_hash": compute_finding_hash("unverified_citation", key, doi),
                }
            )

    high_count = sum(1 for f in findings if f.get("severity") == "high")
    return {
        "auditor": "citation_verifier",
        "passed": high_count == 0,
        "cited_count": len(cited_keys),
        "bib_count": len(bib_keys),
        "verified_pool_size": len(verified_keys | verified_dois),
        "findings": findings,
    }
