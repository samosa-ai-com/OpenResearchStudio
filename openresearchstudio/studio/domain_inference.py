"""Deterministic subject-pack inference and secondary domain-pack parsing."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import yaml

# High-precision word-boundary keywords/phrases per subject pack (weights 2-4).
# Ambiguous bare words ("drift", "calibration", "model", etc.) are intentionally
# phrased specifically so cross-domain noise stays minimal.
DOMAIN_KEYWORDS: dict[str, tuple[tuple[str, int], ...]] = {
    "biomedical-engineering": (
        ("biomedical", 4),
        ("clinical", 4),
        ("patient", 3),
        ("patients", 3),
        ("cohort", 3),
        ("biomarker", 4),
        ("biomarkers", 4),
        ("parkinson", 4),
        ("dystonia", 4),
        ("neurology", 4),
        ("neurological", 4),
        ("eeg", 4),
        ("emg", 4),
        ("ecg", 4),
        ("biosignal", 4),
        ("biosignals", 4),
        ("kinematic", 3),
        ("kinematics", 3),
        ("gait", 3),
        ("sleep staging", 4),
        ("rehabilitation", 3),
        ("wearable", 3),
        ("wearables", 3),
        ("medical imaging", 4),
        ("mri", 3),
        ("ct scan", 3),
        ("radiology", 4),
        ("hipaa", 4),
        ("irb", 3),
        ("consort", 4),
        ("strobe", 4),
        ("tripod", 4),
        ("prisma", 3),
        ("bland-altman", 4),
        ("icc", 2),
        ("clinical video", 4),
        ("de-identification", 3),
        ("anonymization", 2),
        ("voice biomarker", 4),
        ("digital medicine", 4),
        ("biostatistics", 4),
        ("longitudinal", 2),
        ("disease", 3),
        ("diagnosis", 3),
        ("diagnostic", 2),
        ("therapy", 3),
        ("surgical", 3),
        ("prospective trial", 3),
        ("randomized controlled", 4),
        ("health", 2),
        ("hospital", 3),
    ),
    "mathematics": (
        ("combinatorics", 4),
        ("combinatorial", 4),
        ("extremal combinatorics", 4),
        ("permutation", 4),
        ("permutations", 4),
        ("covering array", 4),
        ("covering arrays", 4),
        ("sequence covering", 4),
        ("orthogonal array", 4),
        ("latin square", 4),
        ("design theory", 4),
        ("graph theory", 4),
        ("hypergraph", 4),
        ("matroid", 4),
        ("ramsey", 4),
        ("number theory", 4),
        ("algebraic geometry", 4),
        ("topology", 4),
        ("topological", 3),
        ("theorem", 3),
        ("theorems", 3),
        ("lemma", 3),
        ("lemmas", 3),
        ("corollary", 3),
        ("conjecture", 3),
        ("proof", 3),
        ("proofs", 3),
        ("lean 4", 4),
        ("mathlib", 4),
        ("coq", 3),
        ("isabelle", 3),
        ("formal verification", 3),
        ("symbolic computation", 4),
        ("sympy", 4),
        ("sagemath", 4),
        ("gram-matrix", 4),
        ("gram matrix", 4),
        ("lower bound", 3),
        ("lower bounds", 3),
        ("upper bound", 3),
        ("upper bounds", 3),
        ("spectral bound", 4),
        ("finite field", 4),
        ("finite fields", 4),
        ("subgroup", 4),
        ("automorphism", 4),
        ("isomorphism", 3),
        ("bijection", 4),
        ("enumeration", 3),
        ("generating function", 4),
        ("polynomial", 3),
        ("groebner", 4),
        ("numerical analysis", 4),
        ("coding theory", 4),
        ("cryptography", 3),
        ("pure mathematics", 4),
        ("discrete mathematics", 4),
        ("optimal design", 3),
        ("algebraic construction", 4),
        ("algebraic constructions", 4),
    ),
    "computer-science-ai": (
        ("machine learning", 4),
        ("deep learning", 4),
        ("neural network", 4),
        ("neural networks", 4),
        ("transformer", 4),
        ("transformers", 4),
        ("llm", 4),
        ("llms", 4),
        ("large language model", 4),
        ("foundation model", 4),
        ("foundation models", 4),
        ("reinforcement learning", 4),
        ("representation learning", 4),
        ("self-supervised", 4),
        ("segmentation", 3),
        ("computer vision", 4),
        ("object detection", 4),
        ("pose estimation", 4),
        ("natural language processing", 4),
        ("nlp", 3),
        ("benchmark", 3),
        ("benchmarks", 3),
        ("benchmarking", 3),
        ("ablation", 3),
        ("ablations", 3),
        ("data leakage", 4),
        ("leakage-free", 4),
        ("stratifiedgroupkfold", 4),
        ("cross-validation", 3),
        ("probability calibration", 3),
        ("brier score", 3),
        ("ece", 3),
        ("expected calibration error", 4),
        ("contamination", 3),
        ("pytorch", 4),
        ("scikit-learn", 4),
        ("hyperparameter", 3),
        ("distributed systems", 4),
        ("compiler", 4),
        ("compilers", 4),
        ("database", 3),
        ("databases", 3),
        ("latency", 3),
        ("throughput", 3),
        ("tail latency", 4),
        ("complexity bound", 3),
        ("asymptotic complexity", 4),
        ("neurips", 4),
        ("icml", 4),
        ("iclr", 4),
        ("cvpr", 4),
        ("jmlr", 4),
        ("classifier", 3),
        ("uncertainty-aware", 2),
    ),
    "physics-and-engineering": (
        ("physics", 4),
        ("quantum", 4),
        ("qiskit", 4),
        ("pennylane", 4),
        ("hamiltonian", 4),
        ("condensed matter", 4),
        ("photonics", 4),
        ("optics", 4),
        ("plasma", 4),
        ("thermodynamics", 4),
        ("statistical mechanics", 4),
        ("fluid dynamics", 4),
        ("navier-stokes", 4),
        ("cfd", 4),
        ("pde", 4),
        ("pdes", 4),
        ("ode", 3),
        ("finite element", 4),
        ("finite volume", 4),
        ("mesh refinement", 4),
        ("grid convergence", 4),
        ("gci", 3),
        ("manufactured solutions", 4),
        ("asme v&v", 4),
        ("cfl", 3),
        ("dimensional analysis", 4),
        ("buckingham pi", 4),
        ("reynolds number", 4),
        ("nondimensionalization", 4),
        ("metrology", 4),
        ("uncertainty budget", 4),
        ("gum uncertainty", 4),
        ("calibration traceability", 4),
        ("sensor drift", 4),
        ("lyapunov", 4),
        ("control theory", 4),
        ("state-space", 3),
        ("controllability", 4),
        ("observability", 4),
        ("stability margin", 4),
        ("actuator", 4),
        ("robotics", 3),
        ("aerodynamics", 4),
        ("structural mechanics", 4),
        ("materials science", 4),
        ("dft", 4),
        ("molecular dynamics", 4),
        ("astrophysics", 4),
        ("spectroscopy", 4),
        ("interferometry", 4),
        ("revtex", 4),
        ("signal processing", 3),
        ("wave mechanics", 4),
    ),
    "biology-and-life-sciences": (
        ("biology", 4),
        ("genomics", 4),
        ("rna-seq", 4),
        ("rnaseq", 4),
        ("single-cell", 4),
        ("transcriptomics", 4),
        ("proteomics", 4),
        ("metabolomics", 4),
        ("microbiome", 4),
        ("crispr", 4),
        ("gene expression", 4),
        ("phylogenetics", 4),
        ("cell biology", 4),
        ("molecular biology", 4),
        ("structural biology", 4),
        ("cryo-em", 4),
        ("western blot", 4),
        ("flow cytometry", 4),
        ("immunology", 4),
        ("bioinformatics", 4),
        ("ecology", 3),
        ("biodiversity", 3),
        ("evolutionary", 3),
        ("protein folding", 4),
        ("nextflow", 3),
        ("scanpy", 4),
        ("pydeseq2", 4),
        ("biopython", 4),
    ),
    "neuroscience-and-psychology": (
        ("neuroscience", 4),
        ("psychology", 4),
        ("cognitive", 3),
        ("psychometrics", 4),
        ("behavioral", 3),
        ("fmri", 4),
        ("bids", 3),
        ("nwb", 4),
        ("neuropixels", 4),
        ("spike sorting", 4),
        ("optogenetics", 4),
        ("calcium imaging", 4),
        ("neural circuit", 4),
        ("synaptic", 4),
        ("neuroimaging", 4),
        ("cobidas", 4),
        ("apa jars", 4),
        ("meg", 3),
        ("event-related potential", 4),
        ("questionnaire", 3),
        ("likert", 3),
    ),
    "chemistry-and-materials": (
        ("chemistry", 4),
        ("catalysis", 4),
        ("catalyst", 4),
        ("organic synthesis", 4),
        ("nmr", 4),
        ("hrms", 4),
        ("mass spectrometry", 3),
        ("cheminformatics", 4),
        ("rdkit", 4),
        ("smiles", 4),
        ("qsar", 4),
        ("drug discovery", 4),
        ("medicinal chemistry", 4),
        ("molecular docking", 4),
        ("electrochemistry", 4),
        ("lithium-ion battery", 4),
        ("battery", 3),
        ("materials science", 4),
        ("xrd", 4),
        ("ccdc", 4),
        ("calphad", 4),
        ("polymer", 3),
        ("semiconductor", 3),
        ("nanomaterials", 4),
        ("density functional", 3),
    ),
    "earth-climate-and-environment": (
        ("climate", 4),
        ("climate change", 4),
        ("cmip6", 4),
        ("geophysics", 4),
        ("geoscience", 4),
        ("geospatial", 4),
        ("remote sensing", 4),
        ("satellite imagery", 4),
        ("gis", 4),
        ("hydrology", 4),
        ("oceanography", 4),
        ("atmosphere", 3),
        ("atmospheric", 3),
        ("cryosphere", 4),
        ("carbon cycle", 4),
        ("environmental science", 4),
        ("water quality", 4),
        ("air quality", 4),
        ("geochemistry", 4),
        ("reanalysis", 3),
        ("era5", 4),
        ("agriculture", 3),
        ("soil carbon", 4),
        ("forestry", 3),
        ("netcdf", 3),
    ),
    "statistics-and-data-science": (
        ("statistics", 3),
        ("statistical", 2),
        ("bayesian", 4),
        ("mcmc", 4),
        ("pymc", 4),
        ("stan", 3),
        ("causal inference", 4),
        ("ademp", 4),
        ("monte carlo simulation", 3),
        ("survival analysis", 4),
        ("conformal prediction", 4),
        ("minimax", 4),
        ("semiparametric", 4),
        ("nonparametric", 4),
        ("high-dimensional", 3),
        ("estimand", 4),
        ("propensity score", 4),
        ("e-value", 4),
        ("wambs", 4),
        ("data science", 3),
    ),
    "economics-and-finance": (
        ("economics", 4),
        ("econometrics", 4),
        ("econometric", 4),
        ("macroeconomics", 4),
        ("microeconomics", 4),
        ("difference-in-differences", 4),
        ("instrumental variables", 4),
        ("regression discontinuity", 4),
        ("synthetic control", 4),
        ("asset pricing", 4),
        ("corporate finance", 4),
        ("quantitative finance", 4),
        ("portfolio", 3),
        ("backtest", 4),
        ("sharpe ratio", 4),
        ("factor model", 4),
        ("aea", 3),
        ("jel code", 4),
        ("fiscal data", 4),
        ("inflation", 3),
        ("monetary policy", 4),
    ),
    "social-sciences-and-policy": (
        ("sociology", 4),
        ("political science", 4),
        ("public policy", 4),
        ("ethnography", 4),
        ("qualitative", 3),
        ("mixed methods", 4),
        ("coreq", 4),
        ("srqr", 4),
        ("aapor", 4),
        ("survey weights", 4),
        ("survey experiment", 4),
        ("demography", 4),
        ("international relations", 4),
        ("comparative politics", 4),
        ("education policy", 4),
        ("curriculum", 3),
        ("pedagogy", 4),
        ("poverty", 3),
        ("governance", 3),
        ("interviews", 2),
        ("focus group", 4),
    ),
    "humanities-law-and-interdisciplinary": (
        ("philosophy", 4),
        ("epistemology", 4),
        ("metaphysics", 4),
        ("ethics", 4),
        ("bioethics", 4),
        ("ai ethics", 4),
        ("ai governance", 4),
        ("moral philosophy", 4),
        ("legal doctrine", 4),
        ("jurisdiction", 4),
        ("statute", 4),
        ("precedent", 3),
        ("bluebook", 4),
        ("archival", 4),
        ("historiography", 4),
        ("primary source", 4),
        ("history of science", 4),
        ("sts", 3),
        ("regulation", 2),
        ("humanities", 4),
    ),
}

_STOP_JOURNAL_KEYWORDS = frozenset(
    {
        "analysis",
        "review",
        "survey",
        "validation",
        "modeling",
        "model",
        "optimization",
        "theory",
        "method",
        "methods",
        "data",
        "study",
        "experiment",
        "simulation",
        "computation",
        "video",
        "fairness",
        "safety",
        "evaluation",
        "tracking",
        "classification",
        "recognition",
        "scaling",
        "time series",
        "estimation",
        "filtering",
    }
)

_IGNORED_PACK_TOKENS = frozenset({"", "all", "general", "auto", "*"})


def _compile_term_regex(term: str) -> re.Pattern[str]:
    return re.compile(rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])")


_COMPILED_DOMAIN_KEYWORDS: dict[str, tuple[tuple[str, int, re.Pattern[str]], ...]] = {
    pack_id: tuple((term, weight, _compile_term_regex(term)) for term, weight in entries)
    for pack_id, entries in DOMAIN_KEYWORDS.items()
}


def parse_secondary_domain_packs(raw: Any, primary: str = "") -> list[str]:
    """Normalize a JSON array or list of secondary domain packs cleanly."""
    if raw is None:
        return []
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return []
        try:
            loaded = json.loads(stripped)
            items = loaded if isinstance(loaded, list) else []
        except json.JSONDecodeError:
            items = [part.strip() for part in stripped.split(",")]
    elif isinstance(raw, (list, tuple, set)):
        items = list(raw)
    else:
        return []

    prim_clean = (primary or "").strip().lower()
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, str):
            continue
        pack_id = item.strip()
        low = pack_id.lower()
        if low in _IGNORED_PACK_TOKENS or low == prim_clean or pack_id in seen:
            continue
        seen.add(pack_id)
        out.append(pack_id)
    return out


def _load_extra_journal_keywords(domain_packs_dir: Path | None) -> dict[str, set[str]]:
    if domain_packs_dir is None or not domain_packs_dir.is_dir():
        return {}
    extras: dict[str, set[str]] = {}
    for pack_dir in sorted(p for p in domain_packs_dir.iterdir() if p.is_dir()):
        jdir = pack_dir / "journals"
        if not jdir.is_dir():
            continue
        pack_id = pack_dir.name
        built_in = {term for term, _ in DOMAIN_KEYWORDS.get(pack_id, ())}
        terms: set[str] = set()
        for yf in sorted(jdir.glob("*.yaml")):
            try:
                loaded = yaml.safe_load(yf.read_text(encoding="utf-8", errors="ignore"))
            except Exception:
                continue
            if not isinstance(loaded, dict):
                continue
            for kw in loaded.get("keywords") or []:
                if not isinstance(kw, str):
                    continue
                norm = kw.strip().lower()
                if len(norm) < 3 or norm in _STOP_JOURNAL_KEYWORDS or norm in built_in:
                    continue
                terms.add(norm)
        if terms:
            extras[pack_id] = terms
    return extras


def infer_project_domains(
    name: str,
    description: str = "",
    *,
    domain_packs_dir: Path | None = None,
    fallback_pack: str = "biomedical-engineering",
    allowed_packs: list[str] | set[str] | tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Deterministically infer primary and up to 2 secondary subject packs."""
    allowed_set = (
        {p.strip() for p in allowed_packs if isinstance(p, str) and p.strip()}
        if allowed_packs is not None
        else None
    )
    title_text = (name or "").strip().lower()
    text = f"{name or ''} {description or ''}".strip().lower()
    scores: dict[str, int] = {}
    matched_terms: dict[str, list[str]] = {}

    for pack_id, entries in _COMPILED_DOMAIN_KEYWORDS.items():
        if allowed_set is not None and pack_id not in allowed_set:
            continue
        score = 0
        hits: list[str] = []
        for term, weight, rx in entries:
            if rx.search(text):
                score += weight
                if title_text and rx.search(title_text):
                    score += weight  # Title terms carry 2x weight for primary field disambiguation
                hits.append(term)
        scores[pack_id] = score
        matched_terms[pack_id] = hits

    # Add low-weight (+1) hints from installed journal starter packs
    extra_kw = _load_extra_journal_keywords(domain_packs_dir)
    for pack_id, terms in extra_kw.items():
        if allowed_set is not None and pack_id not in allowed_set:
            continue
        cur_score = scores.get(pack_id, 0)
        cur_hits = matched_terms.setdefault(pack_id, [])
        for term in sorted(terms):
            if _compile_term_regex(term).search(text):
                cur_score += 1
                cur_hits.append(term)
        scores[pack_id] = cur_score

    ranked = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    top_pack, top_score = ranked[0] if ranked else (fallback_pack, 0)

    if top_score >= 3:
        primary = top_pack
        inferred = True
        confidence = "high" if top_score >= 6 else "medium"
        secondary = [
            pack_id
            for pack_id, sc in ranked[1:]
            if pack_id != primary and sc >= 4 and (sc >= 0.35 * top_score or sc >= 6)
        ][:2]
    else:
        primary = (fallback_pack or "biomedical-engineering").strip() or "biomedical-engineering"
        inferred = False
        confidence = "fallback"
        secondary = []

    return {
        "primary": primary,
        "secondary": secondary,
        "inferred": inferred,
        "confidence": confidence,
        "scores": scores,
        "matched_terms": {k: v for k, v in matched_terms.items() if v},
    }
