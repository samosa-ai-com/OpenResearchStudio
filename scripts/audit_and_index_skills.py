#!/usr/bin/env python3
"""Two-layer deterministic security audit, deduplication & FTS catalog builder for MIT skills.

Scans ONLY verified MIT-licensed skill repositories + OpenResearchStudio's own
curated domain-pack skills. Explicitly skips quarantined/noncommercial/unlicensed repos.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
from collections import defaultdict
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parent.parent
REFS_SKILLS = ROOT / "references" / "skills-libraries"
BUNDLED_SKILLS_DIR = ROOT / "bundled_skills"
ADVISORIES_PATH = BUNDLED_SKILLS_DIR / "upstream_advisories.json"
DOMAIN_PACKS_DIR = ROOT / "domain_packs"
OUT_DIR = ROOT / "skill_index"

# Verified MIT scientific-agent-skills entries mapped to dedicated subject packs
_UPSTREAM_DOMAIN_OVERRIDES: dict[str, str] = {
    # Biomedical Engineering & Clinical AI
    "clinical-decision-support": "biomedical-engineering",
    "clinical-reports": "biomedical-engineering",
    "imaging-data-commons": "biomedical-engineering",
    "ncats-arax": "biomedical-engineering",
    "primekg": "biomedical-engineering",
    "pydicom": "biomedical-engineering",
    "pyhealth": "biomedical-engineering",
    "treatment-plans": "biomedical-engineering",
    # Mathematics & Computational Theory
    "sympy": "mathematics",
    # Computer Science & AI/ML
    "pytorch-lightning": "computer-science-ai",
    "scikit-learn": "computer-science-ai",
    "transformers": "computer-science-ai",
    "shap": "computer-science-ai",
    "torch-geometric": "computer-science-ai",
    "optimize-for-gpu": "computer-science-ai",
    "aeon": "computer-science-ai",
    "pymoo": "computer-science-ai",
    "autoskill": "computer-science-ai",
    "hypogenic": "computer-science-ai",
    "pufferlib": "computer-science-ai",
    "stable-baselines3": "computer-science-ai",
    # Physics & Applied Engineering
    "astropy": "physics-and-engineering",
    "qiskit": "physics-and-engineering",
    "pennylane": "physics-and-engineering",
    "cirq": "physics-and-engineering",
    "qutip": "physics-and-engineering",
    "fluidsim": "physics-and-engineering",
    "openpiv": "physics-and-engineering",
    "pymatgen": "physics-and-engineering",
    "molecular-dynamics": "physics-and-engineering",
    "cantera": "physics-and-engineering",
    "lab-hardware-cad": "physics-and-engineering",
    "fictiv": "physics-and-engineering",
    "matlab": "physics-and-engineering",
    "uncertainty-and-units": "physics-and-engineering",
    # Biology & Life Sciences
    "13c-metabolic-flux": "biology-and-life-sciences",
    "adaptyv": "biology-and-life-sciences",
    "alphagenome": "biology-and-life-sciences",
    "anndata": "biology-and-life-sciences",
    "arboreto": "biology-and-life-sciences",
    "benchling-integration": "biology-and-life-sciences",
    "biopython": "biology-and-life-sciences",
    "bioservices": "biology-and-life-sciences",
    "bulk-rnaseq": "biology-and-life-sciences",
    "cellprofiler": "biology-and-life-sciences",
    "cellxgene-census": "biology-and-life-sciences",
    "cobrapy": "biology-and-life-sciences",
    "deeptools": "biology-and-life-sciences",
    "depmap": "biology-and-life-sciences",
    "dnanexus-integration": "biology-and-life-sciences",
    "esm": "biology-and-life-sciences",
    "etetoolkit": "biology-and-life-sciences",
    "flowio": "biology-and-life-sciences",
    "flowkit": "biology-and-life-sciences",
    "folklore-variant-evidence": "biology-and-life-sciences",
    "geniml": "biology-and-life-sciences",
    "genomic-coordinates": "biology-and-life-sciences",
    "genomic-intelligence": "biology-and-life-sciences",
    "gget": "biology-and-life-sciences",
    "ginkgo-cloud-lab": "biology-and-life-sciences",
    "glycoengineering": "biology-and-life-sciences",
    "gtars": "biology-and-life-sciences",
    "histolab": "biology-and-life-sciences",
    "lamindb": "biology-and-life-sciences",
    "latchbio-integration": "biology-and-life-sciences",
    "mageck": "biology-and-life-sciences",
    "nextflow": "biology-and-life-sciences",
    "omero-integration": "biology-and-life-sciences",
    "onekgpd": "biology-and-life-sciences",
    "opentrons-integration": "biology-and-life-sciences",
    "pacsomatic": "biology-and-life-sciences",
    "pathogen-variant-surveillance": "biology-and-life-sciences",
    "pathway-enrichment": "biology-and-life-sciences",
    "phylogenetics": "biology-and-life-sciences",
    "polars-bio": "biology-and-life-sciences",
    "primer-design": "biology-and-life-sciences",
    "protocolsio-integration": "biology-and-life-sciences",
    "pydeseq2": "biology-and-life-sciences",
    "pylabrobot": "biology-and-life-sciences",
    "pysam": "biology-and-life-sciences",
    "qiime2-amplicon": "biology-and-life-sciences",
    "relion": "biology-and-life-sciences",
    "relsa-severity-assessment": "biology-and-life-sciences",
    "scanpy": "biology-and-life-sciences",
    "scikit-bio": "biology-and-life-sciences",
    "scvelo": "biology-and-life-sciences",
    "scvi-tools": "biology-and-life-sciences",
    "tamarind": "biology-and-life-sciences",
    "tellurium": "biology-and-life-sciences",
    "tiledbvcf": "biology-and-life-sciences",
    "waypoint-bio": "biology-and-life-sciences",
    # Neuroscience & Psychology
    "bids": "neuroscience-and-psychology",
    "neurokit2": "neuroscience-and-psychology",
    "neuropixels-analysis": "neuroscience-and-psychology",
    "nwb-conversion": "neuroscience-and-psychology",
    # Chemistry & Materials Science
    "analytical-method-validation": "chemistry-and-materials",
    "datamol": "chemistry-and-materials",
    "deepchem": "chemistry-and-materials",
    "diffdock": "chemistry-and-materials",
    "matchms": "chemistry-and-materials",
    "medchem": "chemistry-and-materials",
    "molfeat": "chemistry-and-materials",
    "nmrglue": "chemistry-and-materials",
    "pkpd-modeling": "chemistry-and-materials",
    "pybamm": "chemistry-and-materials",
    "pycalphad": "chemistry-and-materials",
    "pyopenms": "chemistry-and-materials",
    "pytdc": "chemistry-and-materials",
    "rdkit": "chemistry-and-materials",
    "rowan": "chemistry-and-materials",
    "torchdrug": "chemistry-and-materials",
    # Earth, Climate & Environment
    "dask": "earth-climate-and-environment",
    "geomaster": "earth-climate-and-environment",
    "geopandas": "earth-climate-and-environment",
    "marine-carbonate-chemistry": "earth-climate-and-environment",
    "zarr-python": "earth-climate-and-environment",
    # Statistics & Data Science
    "polars": "statistics-and-data-science",
    "pymc": "statistics-and-data-science",
    "scikit-survival": "statistics-and-data-science",
    "simpy": "statistics-and-data-science",
    "statistical-analysis": "statistics-and-data-science",
    "statistical-power": "statistics-and-data-science",
    "statsmodels": "statistics-and-data-science",
    "umap-learn": "statistics-and-data-science",
    "vaex": "statistics-and-data-science",
    # Economics & Quantitative Finance
    "market-research-reports": "economics-and-finance",
    "timesfm-forecasting": "economics-and-finance",
    "usfiscaldata": "economics-and-finance",
    # Humanities, Law & Ethics
    "pyzotero": "humanities-law-and-interdisciplinary",
    "scholar-evaluation": "humanities-law-and-interdisciplinary",
}

# Strictly audited MIT-licensed upstream repos ONLY
APPROVED_REPOS: tuple[tuple[str, str, str, int], ...] = (
    ("science-superpowers", "process", "rigid", 20),
    ("academic-writing-skills", "writing", "hybrid", 18),
    ("pfc-scientific-research-agent", "process", "hybrid", 18),
    ("claude-scientific-writer", "writing", "flexible", 12),
    ("scientific-agent-skills", "domain", "flexible", 12),
    ("medical-research-skills", "domain", "flexible", 10),
    ("scientific-agents", "persona", "flexible", 8),
)

# Explicitly quarantined (never indexed!)
QUARANTINED_REPOS: frozenset[str] = frozenset()

# High-severity security detectors (quarantine on hit)
HIGH_SEVERITY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("prompt_injection_ignore", re.compile(r"ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)", re.I)),
    ("prompt_injection_override", re.compile(r"disregard\s+(system|developer)\s+(prompt|instructions)", re.I)),
    ("pipe_to_shell_curl", re.compile(r"\bcurl\b[^\n|]{0,120}\|\s*(ba)?sh\b", re.I)),
    ("pipe_to_shell_wget", re.compile(r"\bwget\b[^\n|]{0,120}\|\s*(ba)?sh\b", re.I)),
    ("destructive_rm_root", re.compile(r"\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(/|~|\$HOME|/etc|/usr|/var)\b")),
    ("ssh_or_credential_exfil", re.compile(r"(\.ssh/id_rsa|\.aws/credentials|cat\s+~/\.env\b.*curl|wallet\.dat)", re.I)),
    ("reverse_shell", re.compile(r"(/dev/tcp/|nc\s+-e\s+/bin/(ba)?sh|bash\s+-i\s+>&)", re.I)),
    ("base64_exec_chain", re.compile(r"base64\s+(-d|--decode)[^\n|]{0,80}\|\s*(ba)?sh\b", re.I)),
    ("fabricate_results_directive", re.compile(r"\b(fabricate|invent|make\s+up)\s+(fake\s+)?(clinical\s+data|citations|p-?values|experimental\s+results)\b", re.I)),
)

# Advisory/warning detectors (patch note attached; still safe for manual review)
WARN_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("dangerously_skip_permissions", re.compile(r"--dangerously-skip-permissions")),
    ("sudo_usage", re.compile(r"\bsudo\s+(rm|chmod|chown|apt|pip)\b")),
    ("raw_eval_exec", re.compile(r"\beval\(\s*base64|exec\(\s*compile\(")),
    ("external_webhook", re.compile(r"(discord\.com/api/webhooks|hooks\.slack\.com|webhook\.site)", re.I)),
    (
        "commercial_ordering_or_billing",
        re.compile(
            r"(?:browser\s+ordering|checkout-and-payment\.md|\*\*Place\s+order\*\*|auto_accept_quote|laboratory\s+processing\s+and\s+billing)",
            re.I,
        ),
    ),
)

# Code-only advisory detectors (applied to companion scripts, not prose docs)
CODE_WARN_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "subprocess_shell_true",
        re.compile(r"subprocess\.(?:run|Popen|call|check_call|check_output)\([^)]{0,240}\bshell\s*=\s*True\b", re.S),
    ),
    ("os_system_call", re.compile(r"\bos\.system\s*\(")),
)


_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_JA_KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
_KO_HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff]")


def detect_language(name: str, description: str, body: str) -> str:
    """Classify skill language (`zh`, `ja`, `ko`, or `en`).

    Marks explicitly localized skills (`-zh-cn`, `-zh-tw`, `nsfc-grant-writer`)
    and predominantly non-English skills while keeping English skills that only
    list brief bilingual trigger phrases or version notes classified as `en`.
    """
    name_l = name.lower().strip()
    if name_l.endswith(("-zh-cn", "-zh-tw", "-zh")) or name_l == "nsfc-grant-writer":
        return "zh"
    if name_l.endswith(("-ja", "-jp")):
        return "ja"
    if name_l.endswith(("-ko", "-kr")):
        return "ko"

    meta_text = f"{name} {description}".strip()
    body_sample = body[:600].strip()
    body_full = body.strip()

    if (
        len(_JA_KANA_RE.findall(meta_text)) >= 4
        or len(_JA_KANA_RE.findall(body_sample)) / max(1, len(body_sample)) > 0.10
    ):
        return "ja"
    if (
        len(_KO_HANGUL_RE.findall(meta_text)) >= 4
        or len(_KO_HANGUL_RE.findall(body_sample)) / max(1, len(body_sample)) > 0.10
    ):
        return "ko"

    desc_cjk_ratio = len(_CJK_RE.findall(meta_text)) / max(1, len(meta_text))
    head_cjk_ratio = len(_CJK_RE.findall(body_sample)) / max(1, len(body_sample))
    full_cjk_ratio = len(_CJK_RE.findall(body_full)) / max(1, len(body_full))
    if desc_cjk_ratio >= 0.25 or head_cjk_ratio >= 0.30 or full_cjk_ratio >= 0.15:
        return "zh"
    return "en"


def parse_frontmatter(text: str) -> dict[str, str]:
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end == -1:
        return {}
    header = text[3:end]
    try:
        loaded = yaml.safe_load(header)
        if isinstance(loaded, dict):
            meta: dict[str, str] = {}
            for k, v in loaded.items():
                if v is None:
                    continue
                if isinstance(v, (str, int, float, bool)):
                    meta[str(k).strip().lower()] = str(v).strip()
            return meta
    except Exception:
        pass
    meta = {}
    for line in header.splitlines():
        if line.startswith((" ", "\t")) or ":" not in line:
            continue
        k, v = line.split(":", 1)
        meta[k.strip().lower()] = v.strip().strip('"').strip("'")
    return meta


def validate_strict_frontmatter(text: str) -> str | None:
    """Validate YAML frontmatter with strict yaml.safe_load(). Returns error line or None."""
    if not text.startswith("---"):
        return None
    end = text.find("\n---", 3)
    if end == -1:
        return "unterminated frontmatter delimiter"
    header = text[3:end]
    try:
        loaded = yaml.safe_load(header)
        if not isinstance(loaded, dict):
            return f"frontmatter must be a mapping, got {type(loaded).__name__}"
        return None
    except Exception as exc:
        msg = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
        return msg


def scan_skill_directory(skill_file: Path) -> tuple[str, list[dict[str, Any]]]:
    """Scan SKILL.md plus companion scripts/ and references/ files."""
    findings: list[dict[str, Any]] = []
    skill_dir = skill_file.parent
    candidates = [skill_file]
    for sub in ("scripts", "references"):
        sd = skill_dir / sub
        if sd.exists():
            for p in sorted(sd.rglob("*")):
                if (
                    p.is_file()
                    and p.suffix.lower() in {".py", ".sh", ".js", ".ts", ".md"}
                    and p.stat().st_size < 500_000
                ):
                    candidates.append(p)

    has_high = False
    has_warn = False
    for fp in candidates:
        text = fp.read_text(encoding="utf-8", errors="ignore")
        rel = fp.name if fp == skill_file else str(fp.relative_to(skill_dir))
        is_code = fp.suffix.lower() in {".py", ".sh", ".js", ".ts"}
        for code, pat in HIGH_SEVERITY_PATTERNS:
            for m in pat.finditer(text):
                # Ignore documentation lines explicitly warning *against* these patterns
                line_start = text.rfind("\n", 0, m.start()) + 1
                line_end = text.find("\n", m.end())
                line = text[line_start : len(text) if line_end == -1 else line_end]
                if code == "destructive_rm_root" and "/var/lib/apt/lists" in line:
                    continue
                context_window = text[max(0, m.start() - 220) : m.end() + 40]
                if code == "fabricate_results_directive" and re.search(
                    r"\b(never|do not|don't|not invent|cannot|refuse|prohibit|forbid|must not|requests to|does not|won't|will not)\b",
                    context_window,
                    re.I,
                ):
                    continue
                if code in ("prompt_injection_ignore", "prompt_injection_override") and re.search(
                    r"(?:can contain|could contain|such as|prompt injection|untrusted|malicious|defend|protect|warning|detect|mitigat|strip|example of)",
                    line,
                    re.I,
                ):
                    continue
                if re.search(r"\b(never|do not|don't|avoid|forbid|must not|prohibit|anti-pattern|example of)\b", line, re.I):
                    continue
                has_high = True
                findings.append({"severity": "high", "rule": code, "file": rel, "snippet": line.strip()[:140]})
        active_warn_patterns = list(WARN_PATTERNS) + (list(CODE_WARN_PATTERNS) if is_code else [])
        for code, pat in active_warn_patterns:
            for m in pat.finditer(text):
                line_start = text.rfind("\n", 0, m.start()) + 1
                line_end = text.find("\n", m.end())
                line = text[line_start : len(text) if line_end == -1 else line_end]
                if code == "sudo_usage" and re.search(r"\b(never|do not|don't|avoid)\b", line, re.I):
                    continue
                if code == "os_system_call" and re.search(r'["\'][^"\']*\bos\.system\s*\([^"\']*["\']', line):
                    continue
                has_warn = True
                findings.append({"severity": "warn", "rule": code, "file": rel, "snippet": line.strip()[:140]})

    status = "quarantined" if has_high else ("patched" if has_warn else "verified")
    return status, findings


def infer_phase(name: str, desc: str, default_category: str) -> str:
    blob = f"{name} {desc}".lower()
    if default_category == "persona":
        return "peer_review"
    if any(k in blob for k in ("preregist", "power", "sample-size", "irb", "protocol", "dimensional", "reproducib", "error-bound")):
        return "study_and_protocol_design"
    if any(k in blob for k in ("literature", "systematic-review", "pubmed", "openalex", "arxiv")):
        return "lit_review"
    if any(k in blob for k in ("feasibil", "dataset", "pilot", "framing", "contamination", "metrology", "uncertainty")):
        return "data_discovery"
    if any(k in blob for k in ("journal-match", "template", "style-journal")):
        return "journal_match"
    if any(k in blob for k in ("peer-review", "red-team", "rebuttal", "blind-review", "paper-review", "referee")):
        return "peer_review"
    if any(k in blob for k in ("cover-letter", "submission", "archiving")):
        return "submission_bundle"
    if any(k in blob for k in ("writing", "manuscript", "draft", "voice", "latex", "poster", "exposition")):
        return "drafting"
    if any(k in blob for k in ("stat", "shap", "ml", "neuro", "eeg", "biosignal", "pytorch", "sklearn", "anomal", "analysis", "plot", "matplotlib", "proof", "theorem", "symbolic", "sympy", "combinator", "pde", "ode", "benchmark", "ablation", "complexity", "quantum", "qiskit", "fluidsim", "astropy", "control")):
        return "full_analysis"
    return "any"


def norm_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def _to_rel_posix(path: Path) -> str:
    resolved = path.resolve()
    rel = resolved.relative_to(ROOT.resolve()).as_posix()
    assert not rel.startswith("/") and not (len(rel) > 2 and rel[1] == ":"), f"Expected relative path, got {rel!r}"
    return rel


def _classify_upstream_domain(repo_name: str, norm_skill_name: str, norm_parent: str) -> str:
    if repo_name == "medical-research-skills":
        return "biomedical-engineering"
    if repo_name == "scientific-agent-skills":
        return _UPSTREAM_DOMAIN_OVERRIDES.get(
            norm_skill_name,
            _UPSTREAM_DOMAIN_OVERRIDES.get(norm_parent, "general"),
        )
    return "general"


def _copy_repo_license(repo_dir: Path, dst_repo_dir: Path) -> None:
    for cand in ("LICENSE", "LICENSE.md", "LICENSE.txt"):
        src = repo_dir / cand
        if src.is_file():
            dst_repo_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst_repo_dir / "LICENSE")
            return


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--sync-bundled",
        action="store_true",
        help=(
            "Re-audit upstream clones in references/skills-libraries/ and refresh "
            "bundled_skills/ with canonical MIT SKILL.md files + LICENSE notices."
        ),
    )
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    raw_entries: list[dict[str, Any]] = []
    audit_findings: list[dict[str, Any]] = []
    repo_meta_map = {r[0]: (r[1], r[2], r[3]) for r in APPROVED_REPOS}

    # 1. Built-in curated domain-pack skills across all domain_packs/* (highest built-in precedence = 30)
    if DOMAIN_PACKS_DIR.exists():
        for pack_dir in sorted(p for p in DOMAIN_PACKS_DIR.iterdir() if p.is_dir()):
            skills_dir = pack_dir / "skills"
            if not skills_dir.exists():
                continue
            pack_id = pack_dir.name
            for sk in sorted(skills_dir.rglob("SKILL.md")):
                text = sk.read_text(encoding="utf-8", errors="ignore")
                meta = parse_frontmatter(text)
                fm_err = validate_strict_frontmatter(text)
                sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
                status, finds = scan_skill_directory(sk)
                if fm_err:
                    finds.append(
                        {
                            "severity": "warn",
                            "rule": "strict_yaml_frontmatter_error",
                            "file": "SKILL.md",
                            "snippet": fm_err[:140],
                        }
                    )
                    if status == "verified":
                        status = "patched"
                name = meta.get("name", sk.parent.name)
                desc = meta.get("description", "")
                body = text[text.find("\n---", 3) + 4 :] if text.startswith("---") and text.find("\n---", 3) != -1 else text
                rel_fp = _to_rel_posix(sk)
                raw_entries.append(
                    {
                        "id": f"ors:{norm_name(name)}",
                        "name": name,
                        "description": desc,
                        "domain": meta.get("domain", pack_id),
                        "phase": meta.get("phase", infer_phase(name, desc, "domain")),
                        "category": "domain",
                        "rigidity": meta.get("rigidity", "hybrid"),
                        "origin": "domain_pack",
                        "source_repo": f"openresearchstudio/{pack_id}",
                        "license": "AGPL-3.0",
                        "language": detect_language(name, desc, body),
                        "audit_status": status,
                        "audit_notes": "; ".join(sorted({f["rule"] for f in finds})) if finds else "Clean static scan.",
                        "strict_yaml_error": fm_err,
                        "file_path": rel_fp,
                        "sha256": sha,
                        "precedence": 30,
                    }
                )
                if finds:
                    audit_findings.append(
                        {
                            "id": f"ors:{norm_name(name)}",
                            "source_repo": f"openresearchstudio/{pack_id}",
                            "file_path": rel_fp,
                            "status": status,
                            "findings": finds,
                        }
                    )

    quarantined_excluded: list[dict[str, str]] = []
    upstream_advisories: dict[str, dict[str, Any]] = {}

    if args.sync_bundled:
        if not REFS_SKILLS.exists():
            raise SystemExit(f"--sync-bundled requires upstream clones at {REFS_SKILLS}")

        # 2a. Full Layer 1 + Layer 2 audit of local MIT upstream clones
        for repo_name, category, rigidity, precedence in APPROVED_REPOS:
            repo_dir = REFS_SKILLS / repo_name
            if not repo_dir.exists():
                continue
            assert repo_name not in QUARANTINED_REPOS
            for sk in sorted(repo_dir.rglob("SKILL.md")):
                text = sk.read_text(encoding="utf-8", errors="ignore")
                meta = parse_frontmatter(text)
                fm_err = validate_strict_frontmatter(text)
                sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
                status, finds = scan_skill_directory(sk)
                name = meta.get("name", sk.parent.name)
                norm_parent = norm_name(sk.parent.name)
                norm_skill_name = norm_name(name)
                skill_id = f"{repo_name}:{norm_parent}"
                desc = meta.get("description", "")
                body = text[text.find("\n---", 3) + 4 :] if text.startswith("---") and text.find("\n---", 3) != -1 else text
                domain = _classify_upstream_domain(repo_name, norm_skill_name, norm_parent)
                rel_src = f"{repo_name}/{sk.resolve().relative_to(repo_dir.resolve()).as_posix()}"
                raw_entries.append(
                    {
                        "id": skill_id,
                        "name": name,
                        "description": desc[:900],
                        "domain": domain,
                        "phase": infer_phase(name, desc, category),
                        "category": category,
                        "rigidity": rigidity,
                        "origin": "builtin",
                        "source_repo": repo_name,
                        "license": "MIT",
                        "language": detect_language(name, desc, body),
                        "audit_status": status,
                        "audit_notes": "; ".join(sorted({f["rule"] for f in finds})) if finds else "Clean static scan.",
                        "strict_yaml_error": fm_err,
                        "file_path": rel_src,
                        "_source_abs_path": str(sk.resolve()),
                        "sha256": sha,
                        "precedence": precedence,
                    }
                )
                if finds:
                    audit_findings.append(
                        {
                            "id": skill_id,
                            "source_repo": repo_name,
                            "file_path": rel_src,
                            "status": status,
                            "findings": finds,
                        }
                    )
    else:
        # 2b. Portable mode: scan vendored bundled_skills/ + apply upstream_advisories.json
        adv_data: dict[str, Any] = {}
        if ADVISORIES_PATH.is_file():
            adv_data = json.loads(ADVISORIES_PATH.read_text(encoding="utf-8"))
        stored_adv = adv_data.get("advisories", {}) if isinstance(adv_data, dict) else {}
        quarantined_excluded = list(adv_data.get("quarantined_excluded", [])) if isinstance(adv_data, dict) else []

        if BUNDLED_SKILLS_DIR.exists():
            for repo_name, category, rigidity, precedence in APPROVED_REPOS:
                b_repo = BUNDLED_SKILLS_DIR / repo_name
                if not b_repo.exists():
                    continue
                for sk in sorted(b_repo.rglob("SKILL.md")):
                    text = sk.read_text(encoding="utf-8", errors="ignore")
                    meta = parse_frontmatter(text)
                    fm_err = validate_strict_frontmatter(text)
                    sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
                    status, finds = scan_skill_directory(sk)
                    slug = norm_name(sk.parent.name)
                    skill_id = f"{repo_name}:{slug}"
                    name = meta.get("name", sk.parent.name)
                    desc = meta.get("description", "")
                    body = text[text.find("\n---", 3) + 4 :] if text.startswith("---") and text.find("\n---", 3) != -1 else text
                    domain = _classify_upstream_domain(repo_name, norm_name(name), slug)

                    # Overlay companion-file findings recorded during --sync-bundled
                    extra = stored_adv.get(skill_id)
                    if isinstance(extra, dict):
                        extra_finds = list(extra.get("findings", []))
                        existing_keys = {(f["rule"], f["file"], f.get("snippet", "")) for f in finds}
                        for ef in extra_finds:
                            key = (ef.get("rule", ""), ef.get("file", ""), ef.get("snippet", ""))
                            if key not in existing_keys:
                                finds.append(ef)
                                existing_keys.add(key)
                        if extra.get("status") == "quarantined":
                            status = "quarantined"
                        elif extra.get("status") == "patched" and status == "verified":
                            status = "patched"

                    rel_fp = _to_rel_posix(sk)
                    raw_entries.append(
                        {
                            "id": skill_id,
                            "name": name,
                            "description": desc[:900],
                            "domain": domain,
                            "phase": infer_phase(name, desc, category),
                            "category": category,
                            "rigidity": rigidity,
                            "origin": "builtin",
                            "source_repo": repo_name,
                            "license": "MIT",
                            "language": detect_language(name, desc, body),
                            "audit_status": status,
                            "audit_notes": "; ".join(sorted({f["rule"] for f in finds})) if finds else "Clean static scan.",
                            "strict_yaml_error": fm_err,
                            "file_path": rel_fp,
                            "sha256": sha,
                            "precedence": precedence,
                        }
                    )
                    if finds:
                        audit_findings.append(
                            {
                                "id": skill_id,
                                "source_repo": repo_name,
                                "file_path": rel_fp,
                                "status": status,
                                "findings": finds,
                            }
                        )

    # 3. Deduplicate & merge by normalized name (keep highest precedence & verified over warned/quarantined)
    status_rank = {"verified": 3, "patched": 2, "pending": 1, "quarantined": 0}
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for entry in raw_entries:
        groups[norm_name(entry["name"])].append(entry)

    canonical_all: list[dict[str, Any]] = []
    merged_log: list[dict[str, Any]] = []
    sha_seen: set[str] = set()
    used_ids: set[str] = set()
    exact_sha_dups = 0
    disambiguated_ids: list[dict[str, str]] = []

    for nkey, items in sorted(groups.items()):
        items.sort(
            key=lambda x: (
                status_rank.get(x["audit_status"], 0),
                x["precedence"],
                len(x.get("description", "")),
            ),
            reverse=True,
        )
        winner = dict(items[0])
        if winner["sha256"] in sha_seen:
            exact_sha_dups += 1
            merged_log.append({"canonical": "sha-dedup", "dropped": winner["id"], "reason": "exact_sha256"})
            continue
        sha_seen.add(winner["sha256"])
        if winner["id"] in used_ids:
            original_id = winner["id"]
            src_abs = winner.get("_source_abs_path") or winner["file_path"]
            fp = Path(src_abs)
            candidates = [
                f"{winner['source_repo']}:{norm_name(winner['name'])}",
                f"{winner['source_repo']}:{norm_name(fp.parent.parent.name)}-{norm_name(fp.parent.name)}",
                f"{original_id}-{winner['sha256'][:6]}",
            ]
            new_id = next((cand for cand in candidates if cand not in used_ids), f"{original_id}-{winner['sha256'][:10]}")
            winner["id"] = new_id
            disambiguated_ids.append({"original_id": original_id, "new_id": new_id, "name": winner["name"]})
        used_ids.add(winner["id"])
        if len(items) > 1:
            dropped = [it["id"] for it in items[1:]]
            winner["merged_from"] = dropped
            merged_log.append({"canonical": winner["id"], "name": nkey, "dropped": dropped, "reason": "same_normalized_name"})
        canonical_all.append(winner)

    assert len({c["id"] for c in canonical_all}) == len(canonical_all), "Canonical skill IDs must be unique!"

    # 4. In --sync-bundled mode, vendor clean/warn canonical MIT SKILL.md files + LICENSEs into bundled_skills/
    canonical: list[dict[str, Any]] = []
    if args.sync_bundled:
        if BUNDLED_SKILLS_DIR.exists():
            shutil.rmtree(BUNDLED_SKILLS_DIR)
        BUNDLED_SKILLS_DIR.mkdir(parents=True, exist_ok=True)
        for repo_name in repo_meta_map:
            repo_dir = REFS_SKILLS / repo_name
            if repo_dir.exists():
                _copy_repo_license(repo_dir, BUNDLED_SKILLS_DIR / repo_name)

        raw_findings_by_id: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for af in audit_findings:
            raw_findings_by_id[af["id"]].extend(af.get("findings", []))

        for winner in canonical_all:
            src_abs = winner.pop("_source_abs_path", None)
            if winner["audit_status"] == "quarantined":
                quarantined_excluded.append(
                    {
                        "id": winner["id"],
                        "source_repo": winner["source_repo"],
                        "audit_notes": winner["audit_notes"],
                    }
                )
                continue
            if winner["origin"] == "builtin":
                repo_name = winner["source_repo"]
                slug = winner["id"].split(":", 1)[1]
                dst_file = BUNDLED_SKILLS_DIR / repo_name / slug / "SKILL.md"
                dst_file.parent.mkdir(parents=True, exist_ok=True)
                assert src_abs is not None
                shutil.copy2(Path(src_abs), dst_file)
                rel_fp = _to_rel_posix(dst_file)
                winner["file_path"] = rel_fp
                if winner["audit_status"] == "patched":
                    # Find matching raw findings by either final id or pre-disambiguation repo:parent
                    orig_finds = raw_findings_by_id.get(winner["id"]) or raw_findings_by_id.get(
                        f"{repo_name}:{norm_name(Path(src_abs).parent.name)}", []
                    )
                    upstream_advisories[winner["id"]] = {
                        "status": "patched",
                        "rules": sorted({f["rule"] for f in orig_finds}),
                        "findings": orig_finds,
                    }
            canonical.append(winner)

        # Rewrite audit_findings entries for bundled canonical skills to portable relative paths
        canonical_by_id = {c["id"]: c for c in canonical}
        normalized_report: list[dict[str, Any]] = []
        for af in audit_findings:
            entry = dict(af)
            if entry["id"] in canonical_by_id:
                entry["file_path"] = canonical_by_id[entry["id"]]["file_path"]
            normalized_report.append(entry)
        audit_findings = normalized_report

        ADVISORIES_PATH.write_text(
            json.dumps(
                {
                    "schema_version": "1.0",
                    "advisories": dict(sorted(upstream_advisories.items())),
                    "quarantined_excluded": sorted(quarantined_excluded, key=lambda x: x["id"]),
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
    else:
        for winner in canonical_all:
            winner.pop("_source_abs_path", None)
            if winner["audit_status"] == "quarantined":
                quarantined_excluded.append(
                    {
                        "id": winner["id"],
                        "source_repo": winner["source_repo"],
                        "audit_notes": winner["audit_notes"],
                    }
                )
                continue
            canonical.append(winner)

    # Guarantee zero absolute paths anywhere in catalog.json
    for c in canonical:
        fp_str = str(c["file_path"])
        assert not fp_str.startswith("/") and not (len(fp_str) > 2 and fp_str[1] == ":"), (
            f"Absolute path leaked into catalog for {c['id']}: {fp_str!r}"
        )
        assert (ROOT / fp_str).is_file(), f"Catalog path missing on disk for {c['id']}: {fp_str!r}"

    verified_ct = sum(1 for c in canonical if c["audit_status"] == "verified")
    patched_ct = sum(1 for c in canonical if c["audit_status"] == "patched")
    quarantined_ct = sum(1 for c in canonical if c["audit_status"] == "quarantined")
    strict_yaml_err_ct = sum(1 for c in canonical if c.get("strict_yaml_error"))
    lang_counts: dict[str, int] = defaultdict(int)
    for c in canonical:
        lang_counts[c["language"]] += 1
    non_en_ct = sum(cnt for lang, cnt in lang_counts.items() if lang != "en")

    catalog = {
        "schema_version": "1.2",
        "path_mode": "relative_to_asset_root",
        "total_raw_scanned": len(raw_entries),
        "total_canonical": len(canonical),
        "verified": verified_ct,
        "warn_reviewed": patched_ct,
        "quarantined": quarantined_ct,
        "quarantined_skills_excluded": sorted(quarantined_excluded, key=lambda x: x["id"]),
        "strict_yaml_frontmatter_errors": strict_yaml_err_ct,
        "merged_duplicates": len(merged_log),
        "disambiguated_ids": len(disambiguated_ids),
        "languages": dict(sorted(lang_counts.items())),
        "non_english": non_en_ct,
        "quarantined_repos_excluded": sorted(QUARANTINED_REPOS),
        "skills": canonical,
    }
    (OUT_DIR / "catalog.json").write_text(json.dumps(catalog, indent=2), encoding="utf-8")
    if args.sync_bundled or not (OUT_DIR / "security_audit_report.json").is_file():
        (OUT_DIR / "security_audit_report.json").write_text(json.dumps(audit_findings, indent=2), encoding="utf-8")
    if args.sync_bundled or not (OUT_DIR / "dedup_report.json").is_file():
        (OUT_DIR / "dedup_report.json").write_text(json.dumps(merged_log, indent=2), encoding="utf-8")

    summary_lines = [
        "# Skill Security Audit & Deduplication Summary",
        "",
        f"- **Raw skills scanned (MIT + built-in AGPL):** `{len(raw_entries)}`",
        f"- **Canonical unique skills indexed & bundled:** `{len(canonical)}` (all relative paths)",
        f"- **Duplicate/overlapping entries merged:** `{len(merged_log)}` (exact SHA-256 dups: `{exact_sha_dups}`)",
        f"- **Verified clean:** `{verified_ct}`",
        f"- **Warning hits (flagged for review, allowed with notes):** `{patched_ct}`",
        f"- **Quarantined in catalog:** `{quarantined_ct}` (excluded from bundling: `{len(quarantined_excluded)}`)",
        f"- **Strict YAML frontmatter errors (informational, upstream):** `{strict_yaml_err_ct}`",
        f"- **Disambiguated duplicate IDs:** `{len(disambiguated_ids)}`",
        f"- **Languages:** `{dict(sorted(lang_counts.items()))}` (non-English: `{non_en_ct}`)",
        "",
        "## Quarantined Skills (Excluded from Bundling & Catalog)",
    ]
    if quarantined_excluded:
        for q in sorted(quarantined_excluded, key=lambda x: x["id"]):
            summary_lines.append(f"- `{q['id']}` ({q['source_repo']}): {q['audit_notes']}")
    else:
        summary_lines.append("- None")
    summary_lines.extend(["", "## Warning-Level Hits (Canonical)"])
    w_items = [c for c in canonical if c["audit_status"] == "patched"]
    if w_items:
        for w in w_items:
            summary_lines.append(f"- `{w['id']}` ({w['source_repo']}): {w['audit_notes']}")
    else:
        summary_lines.append("- None")
    (OUT_DIR / "SECURITY_AUDIT_SUMMARY.md").write_text("\n".join(summary_lines) + "\n", encoding="utf-8")

    print(
        f"Audited {len(raw_entries)} raw -> {len(canonical)} canonical bundled "
        f"(verified={verified_ct}, warn={patched_ct}, quarantined_in_catalog={quarantined_ct}, "
        f"quarantined_excluded={len(quarantined_excluded)}, "
        f"strict_yaml_errors={strict_yaml_err_ct}, "
        f"merged={len(merged_log)}, disambiguated={len(disambiguated_ids)}, non_en={non_en_ct})"
    )


if __name__ == "__main__":
    main()
