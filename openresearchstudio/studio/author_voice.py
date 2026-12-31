"""Scientific Author Voice Profiler, Science-First Quality Filter & Edit-Diff Learner.

Combines:
1. Multi-author corpus weighting (`sole_author` > `first_author_sections` > `co_authored_shared`)
   so co-authors/PIs/copy-editors do not contaminate the user's personal baseline.
2. Deterministic per-section stylometry (sentence length IQR & burstiness, active "We" vs passive
   ratio, punctuation density, valid epistemic hedging, transitions, locked terminology).
3. Science-First Quality Filter: clamps unreadable style extremes, flags/excludes overclaiming,
   and rejects flawed exemplar paragraphs (repeated words, >45-word run-ons, unmatched parens,
   cliche fillers) so personal voice NEVER compromises scientific clarity or accuracy.
4. PRELUDE/CIPHER-inspired human edit-diff learning over project git history (`ORS-Agent-Role: human`).
5. Auto-synced lab overlay skill (`<data_dir>/custom_skills/my-author-voice/SKILL.md`, precedence 50)
   requiring ZERO new MCP tools.
"""

from __future__ import annotations

import difflib
import json
import math
import re
import shutil
import subprocess
import uuid
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openresearchstudio.studio.path_security import atomic_write_text

CANONICAL_SECTIONS: tuple[str, ...] = (
    "abstract",
    "introduction",
    "methods",
    "results",
    "discussion",
    "general",
)

TIER_WEIGHTS: dict[str, float] = {
    "sole_author": 1.0,
    "first_author_sections": 0.8,
    "co_authored_shared": 0.35,
}

# Science-First readability & rigor clamp bounds
SENT_LEN_MEDIAN_MIN = 12.0
SENT_LEN_MEDIAN_MAX = 24.0
SENT_LEN_P75_MAX = 32.0
SENT_LEN_STD_MIN = 4.0
SENT_LEN_STD_MAX = 12.0
PARA_SENTS_MIN = 2.5
PARA_SENTS_MAX = 7.0
EXEMPLAR_MAX_RUNON_WORDS = 45

OVERCLAIM_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("proves_that", re.compile(r"\bproves?\s+that\b", re.I)),
    ("conclusively_proves", re.compile(r"\bconclusively\s+prov\w+\b", re.I)),
    ("definitively_proves", re.compile(r"\bdefinitively\s+prov\w+\b", re.I)),
    ("undeniably", re.compile(r"\bundeniably\b", re.I)),
    ("always_causes", re.compile(r"\balways\s+caus\w+\b", re.I)),
    ("100_pct_accurate", re.compile(r"\b100%\s+(?:accurate|guaranteed|certain|effective)\b", re.I)),
    ("guarantees_that", re.compile(r"\bguarantees?\s+that\b", re.I)),
)

DEFAULT_BANNED_CLICHES: tuple[str, ...] = (
    "delve",
    "tapestry",
    "testament",
    "groundbreaking",
    "pivotal",
    "seamless",
    "seamlessly",
    "revolutionize",
    "realm",
    "vibrant",
    "underscores the importance",
    "it is worth noting that",
)

HEDGING_PHRASES: tuple[str, ...] = (
    "suggests",
    "suggest",
    "indicates",
    "indicate",
    "consistent with",
    "may",
    "appears to",
    "associated with",
    "warrants",
    "could",
    "likely",
)

TRANSITION_PHRASES: tuple[str, ...] = (
    "however",
    "in contrast",
    "whereas",
    "consequently",
    "therefore",
    "moreover",
    "additionally",
    "furthermore",
    "notably",
    "importantly",
    "specifically",
    "nevertheless",
)

_ABBREV_RE = re.compile(
    r"\b(?:et al|Fig|Figs|Eq|Eqs|Ref|Refs|Tab|Dr|Prof|Mr|Mrs|Ms|e\.g|i\.e|vs|cf|approx|No|p|pp|St)\.",
    re.I,
)
_PASSIVE_RE = re.compile(
    r"\b(?:was|were|is|are|been|be)\s+(?:\w+ly\s+)?[a-z]+ed\b",
    re.I,
)
_ACTIVE_WE_RE = re.compile(r"\b(?:we|our)\b", re.I)
_REPEATED_WORD_RE = re.compile(r"\b([a-z]{2,})\s+\1\b", re.I)
_STOPWORDS = frozenset(
    {
        "the", "and", "for", "that", "this", "with", "from", "were", "was", "are",
        "have", "has", "had", "not", "but", "our", "their", "they", "which", "when",
        "where", "what", "who", "whom", "been", "being", "into", "than", "then",
        "also", "more", "most", "some", "such", "only", "both", "each", "over",
        "under", "between", "through", "after", "before", "during", "using", "used",
        "based", "data", "study", "results", "method", "methods", "table", "figure",
        "analysis", "model", "models", "these", "those", "there", "will", "would",
        "could", "should", "can", "may", "might", "while", "about", "because",
    }
)

_SECTION_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("abstract", re.compile(r"^(?:abstract|summary)\b", re.I)),
    ("introduction", re.compile(r"^(?:introduction|background)\b", re.I)),
    ("methods", re.compile(r"^(?:materials?\s+and\s+)?(?:methods?|methodology|study\s+design|experimental\s+setup|patients?\s+and\s+methods?)\b", re.I)),
    ("results", re.compile(r"^(?:results?|findings|experimental\s+results?)\b", re.I)),
    ("discussion", re.compile(r"^(?:discussion|conclusion|conclusions|implications|limitations)\b", re.I)),
)
_REF_HEADING_RE = re.compile(r"^(?:references?|bibliography|works\s+cited|acknowledg(?:e)?ments?)\b", re.I)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def voice_profile_dir(data_dir: Path) -> Path:
    return data_dir / "voice_profile"


def voice_profile_path(data_dir: Path) -> Path:
    return voice_profile_dir(data_dir) / "profile.json"


def voice_skill_path(data_dir: Path) -> Path:
    return data_dir / "custom_skills" / "my-author-voice" / "SKILL.md"


def _empty_profile() -> dict[str, Any]:
    return {
        "version": 1,
        "enabled": True,
        "updated_at": _utc_now_iso(),
        "samples": [],
        "metrics_overall": {},
        "targets_overall": {},
        "metrics_by_section": {},
        "targets_by_section": {},
        "exemplars": {},
        "filtered_out_flaws": [],
        "learned_rules": [],
        "custom_rules": [],
        "banned_phrases": list(DEFAULT_BANNED_CLICHES),
        "locked_terms": [],
        "disabled_exemplar_ids": [],
        "skill_id": "lab:my-author-voice",
    }


def load_voice_profile(data_dir: Path) -> dict[str, Any]:
    path = voice_profile_path(data_dir)
    if not path.is_file():
        return _empty_profile()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            base = _empty_profile()
            base.update(raw)
            return base
    except Exception:
        pass
    return _empty_profile()


def save_voice_profile(data_dir: Path, profile: dict[str, Any]) -> dict[str, Any]:
    profile["updated_at"] = _utc_now_iso()
    p = voice_profile_path(data_dir)
    p.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(p, json.dumps(profile, indent=2, ensure_ascii=False))
    return profile


def extract_text_from_file(file_path: Path) -> str:
    """Extract plain prose text from `.md`, `.tex`, `.txt`, or `.pdf`."""
    ext = file_path.suffix.lower()
    if ext == ".pdf":
        pdftotext = shutil.which("pdftotext")
        if not pdftotext:
            raise ValueError("PDF text extraction requires `pdftotext` (poppler-utils) on this host.")
        proc = subprocess.run(
            [pdftotext, "-layout", str(file_path), "-"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
            check=False,
        )
        if proc.returncode != 0:
            raise ValueError(f"Failed to extract text from PDF: {proc.stderr.strip() or 'pdftotext error'}")
        text = proc.stdout.strip()
        if not text:
            raise ValueError("PDF contains no extractable text (may be scanned image).")
        return text
    if ext in {".md", ".markdown", ".tex", ".txt", ".rst"}:
        return file_path.read_text(encoding="utf-8", errors="ignore")
    raise ValueError(f"Unsupported writing sample file type: {ext or '(none)'}. Use .pdf, .tex, .md, or .txt.")


def _strip_markup(raw_text: str) -> str:
    text = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    # Remove fenced code blocks and display math
    text = re.sub(r"```.*?```", "\n", text, flags=re.S)
    text = re.sub(r"\$\$.*?\$\$", " ", text, flags=re.S)
    # Remove LaTeX non-prose environments
    for env in ("equation", "equation\\*", "align", "align\\*", "table", "table\\*", "figure", "figure\\*", "verbatim", "lstlisting", "thebibliography"):
        text = re.sub(rf"\\begin\{{{env}\}}.*?\\end\{{{env}\}}", "\n", text, flags=re.S | re.I)
    # Strip citations/refs/labels, keep inline formatted text
    text = re.sub(r"\\(?:cite|citep|citet|ref|eqref|label|autoref|cref)\{[^}]*\}", "", text)
    text = re.sub(r"\\(?:textbf|textit|emph|underline|text|mathrm)\{([^}]*)\}", r"\1", text)
    text = re.sub(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?", " ", text)
    # Drop markdown table lines and inline comments
    lines = [ln for ln in text.splitlines() if not ln.strip().startswith("|") and not ln.strip().startswith("%")]
    return "\n".join(lines)


def _classify_heading(heading: str) -> str | None:
    cleaned = re.sub(r"^[0-9IVXLC]+(?:\.[0-9]+)*[\.\)\s:-]*", "", heading.strip()).strip()
    if not cleaned:
        return None
    if _REF_HEADING_RE.match(cleaned):
        return "__references__"
    for sec, pat in _SECTION_RULES:
        if pat.match(cleaned):
            return sec
    return None


def split_into_sections(raw_text: str) -> dict[str, str]:
    """Split Markdown, LaTeX, or PDF-extracted academic text into canonical sections."""
    lines = raw_text.replace("\r\n", "\n").replace("\r", "\n").splitlines()
    buckets: dict[str, list[str]] = {}
    current = "general"
    skip_refs = False

    md_head_re = re.compile(r"^\s*#{1,4}\s+(.+?)\s*$")
    tex_head_re = re.compile(r"^\s*\\(?:sub)*section\*?\{([^}]+)\}")
    tex_abs_start = re.compile(r"^\s*\\begin\{abstract\}", re.I)
    tex_abs_end = re.compile(r"^\s*\\end\{abstract\}", re.I)
    plain_head_re = re.compile(
        r"^\s*(?:[0-9IVXLC]+(?:\.[0-9]+)*[\.\)\s]+)?(abstract|summary|introduction|background|(?:materials?\s+and\s+)?methods?|methodology|study\s+design|results?|findings|discussion|conclusions?|references?|bibliography)\s*[:.]?\s*$",
        re.I,
    )

    for line in lines:
        if tex_abs_start.match(line):
            current = "abstract"
            skip_refs = False
            continue
        if tex_abs_end.match(line):
            current = "general"
            continue

        heading_text: str | None = None
        m_md = md_head_re.match(line)
        m_tex = tex_head_re.match(line)
        m_plain = plain_head_re.match(line)
        if m_md:
            heading_text = m_md.group(1)
        elif m_tex:
            heading_text = m_tex.group(1)
        elif m_plain:
            heading_text = m_plain.group(1)

        if heading_text is not None:
            mapped = _classify_heading(heading_text)
            if mapped == "__references__":
                skip_refs = True
                continue
            if mapped is not None:
                current = mapped
                skip_refs = False
                continue

        if skip_refs:
            continue
        buckets.setdefault(current, []).append(line)

    out: dict[str, str] = {}
    for sec, sec_lines in buckets.items():
        cleaned = _strip_markup("\n".join(sec_lines)).strip()
        if cleaned:
            out[sec] = cleaned
    return out


def _split_sentences(text: str) -> list[str]:
    safe = _ABBREV_RE.sub(lambda m: m.group(0).replace(".", "\u2024"), text)
    safe = re.sub(r"(\d)\.(\d)", lambda m: f"{m.group(1)}\u2024{m.group(2)}", safe)
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9(\[\"'])", safe)
    out: list[str] = []
    for p in parts:
        restored = p.replace("\u2024", ".").strip()
        restored = re.sub(r"\s+", " ", restored)
        if len(re.findall(r"[A-Za-z0-9'-]+", restored)) >= 3:
            out.append(restored)
    return out


def _quantile(sorted_vals: list[float], q: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    pos = (len(sorted_vals) - 1) * q
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def _count_words(text: str) -> int:
    return len(re.findall(r"[A-Za-z0-9'-]+", text))


def compute_prose_metrics(text: str) -> dict[str, Any]:
    """Compute deterministic computational stylometry metrics for scientific prose."""
    cleaned = _strip_markup(text)
    paragraphs = [re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n+", cleaned) if _count_words(p) >= 12]
    sentences = _split_sentences(cleaned)
    word_count = _count_words(cleaned)

    if not sentences or word_count == 0:
        return {
            "word_count": word_count,
            "sentence_count": 0,
            "sentence_len_median": 0.0,
            "sentence_len_p25": 0.0,
            "sentence_len_p75": 0.0,
            "sentence_len_std": 0.0,
            "paragraph_sentences_median": 0.0,
            "active_we_ratio": 0.0,
            "punctuation_per_100w": {"commas": 0.0, "semicolons": 0.0, "colons": 0.0, "parentheses": 0.0, "em_dashes": 0.0},
            "hedging_counts": {},
            "transition_counts": {},
            "locked_terms": [],
        }

    sent_lens = sorted(float(_count_words(s)) for s in sentences)
    mean_len = sum(sent_lens) / len(sent_lens)
    variance = sum((x - mean_len) ** 2 for x in sent_lens) / max(1, len(sent_lens))

    para_sent_counts = sorted(float(max(1, len(_split_sentences(p)))) for p in paragraphs) if paragraphs else [float(len(sentences))]

    active_hits = 0
    passive_hits = 0
    for s in sentences:
        if _ACTIVE_WE_RE.search(s):
            active_hits += 1
        elif _PASSIVE_RE.search(s):
            passive_hits += 1
    voice_denom = active_hits + passive_hits
    active_ratio = (active_hits / voice_denom) if voice_denom > 0 else 0.0

    scale = 100.0 / max(1, word_count)
    punct = {
        "commas": round(cleaned.count(",") * scale, 2),
        "semicolons": round(cleaned.count(";") * scale, 2),
        "colons": round(cleaned.count(":") * scale, 2),
        "parentheses": round(cleaned.count("(") * scale, 2),
        "em_dashes": round(cleaned.count("—") * scale, 2),
    }

    low = cleaned.lower()
    hedges: dict[str, int] = {}
    for ph in HEDGING_PHRASES:
        cnt = len(re.findall(rf"\b{re.escape(ph)}\b", low))
        if cnt > 0:
            hedges[ph] = cnt

    transitions: dict[str, int] = {}
    for tr in TRANSITION_PHRASES:
        cnt = len(re.findall(rf"\b{re.escape(tr)}\b", low))
        if cnt > 0:
            transitions[tr] = cnt

    # Extract repeated domain terms (capitalized acronyms or 2-word technical terms >= 2x)
    acronyms = re.findall(r"\b[A-Z]{2,8}(?:-[A-Z0-9]{1,6})?\b", cleaned)
    term_counts: Counter[str] = Counter(a for a in acronyms if a not in {"USA", "PDF", "DOI", "URL"})
    words = [w.lower() for w in re.findall(r"\b[a-z][a-z-]{4,}\b", cleaned)]
    for w in words:
        if w not in _STOPWORDS:
            term_counts[w] += 1
    locked_terms = [t for t, c in term_counts.most_common(12) if c >= 3]

    return {
        "word_count": word_count,
        "sentence_count": len(sentences),
        "sentence_len_median": round(_quantile(sent_lens, 0.5), 2),
        "sentence_len_p25": round(_quantile(sent_lens, 0.25), 2),
        "sentence_len_p75": round(_quantile(sent_lens, 0.75), 2),
        "sentence_len_std": round(math.sqrt(variance), 2),
        "paragraph_sentences_median": round(_quantile(para_sent_counts, 0.5), 2),
        "active_we_ratio": round(active_ratio, 3),
        "punctuation_per_100w": punct,
        "hedging_counts": hedges,
        "transition_counts": transitions,
        "locked_terms": locked_terms,
    }


def detect_overclaims(text: str) -> list[dict[str, str]]:
    hits: list[dict[str, str]] = []
    seen: set[str] = set()
    for code, pat in OVERCLAIM_PATTERNS:
        m = pat.search(text)
        if m and code not in seen:
            seen.add(code)
            start = max(0, m.start() - 35)
            end = min(len(text), m.end() + 35)
            hits.append(
                {
                    "code": code,
                    "phrase": m.group(0),
                    "snippet": re.sub(r"\s+", " ", text[start:end]).strip(),
                }
            )
    return hits


def clamp_voice_targets(raw_metrics: dict[str, Any], *, label: str = "overall") -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Clamp raw stylometric values into scientifically clear bounds and record filtered flaws."""
    if not raw_metrics or int(raw_metrics.get("sentence_count") or 0) == 0:
        return dict(raw_metrics), []

    targets = dict(raw_metrics)
    flaws: list[dict[str, Any]] = []

    med = float(raw_metrics.get("sentence_len_median", 0.0))
    clamped_med = min(SENT_LEN_MEDIAN_MAX, max(SENT_LEN_MEDIAN_MIN, med))
    if abs(clamped_med - med) >= 0.5:
        targets["sentence_len_median"] = round(clamped_med, 2)
        flaws.append(
            {
                "kind": "clamped_readability",
                "scope": label,
                "field": "sentence_len_median",
                "raw_value": med,
                "clamped_value": round(clamped_med, 2),
                "message": (
                    f"Raw {label} median sentence length ({med:.1f} words) falls outside the clear "
                    f"scientific range [{SENT_LEN_MEDIAN_MIN:.0f}–{SENT_LEN_MEDIAN_MAX:.0f}]; clamped to {clamped_med:.1f} words."
                ),
            }
        )

    p75 = float(raw_metrics.get("sentence_len_p75", 0.0))
    if p75 > SENT_LEN_P75_MAX:
        targets["sentence_len_p75"] = SENT_LEN_P75_MAX
        flaws.append(
            {
                "kind": "clamped_readability",
                "scope": label,
                "field": "sentence_len_p75",
                "raw_value": p75,
                "clamped_value": SENT_LEN_P75_MAX,
                "message": (
                    f"Upper-quartile sentence length ({p75:.1f} words) exceeds {SENT_LEN_P75_MAX:.0f} words; "
                    f"clamped so the agent avoids copying run-on sentences."
                ),
            }
        )

    std = float(raw_metrics.get("sentence_len_std", 0.0))
    clamped_std = min(SENT_LEN_STD_MAX, max(SENT_LEN_STD_MIN, std))
    if abs(clamped_std - std) >= 0.5:
        targets["sentence_len_std"] = round(clamped_std, 2)

    para_med = float(raw_metrics.get("paragraph_sentences_median", 0.0))
    clamped_para = min(PARA_SENTS_MAX, max(PARA_SENTS_MIN, para_med))
    if abs(clamped_para - para_med) >= 0.5 and para_med > 0:
        targets["paragraph_sentences_median"] = round(clamped_para, 2)
        flaws.append(
            {
                "kind": "clamped_readability",
                "scope": label,
                "field": "paragraph_sentences_median",
                "raw_value": para_med,
                "clamped_value": round(clamped_para, 2),
                "message": (
                    f"Raw {label} paragraph length ({para_med:.1f} sentences) clamped to "
                    f"[{PARA_SENTS_MIN:.1f}–{PARA_SENTS_MAX:.1f}] sentences for scannability."
                ),
            }
        )

    return targets, flaws


def _paragraph_flaw_reasons(para: str, banned_phrases: list[str]) -> list[str]:
    reasons: list[str] = []
    if _REPEATED_WORD_RE.search(para):
        reasons.append("repeated adjacent word")
    sents = _split_sentences(para)
    if any(_count_words(s) > EXEMPLAR_MAX_RUNON_WORDS for s in sents):
        reasons.append(f"run-on sentence (>{EXEMPLAR_MAX_RUNON_WORDS} words)")
    if para.count("(") != para.count(")"):
        reasons.append("unmatched parentheses")
    if any(re.match(r"^[a-z]", s) for s in sents):
        reasons.append("lowercase sentence start")
    low = para.lower()
    for ph in banned_phrases:
        if ph.strip() and ph.strip().lower() in low:
            reasons.append(f"cliche filler ({ph})")
            break
    overclaims = detect_overclaims(para)
    if overclaims:
        reasons.append(f"overclaiming ({overclaims[0]['phrase']})")
    return reasons


def _weighted_avg(pairs: list[tuple[float, float]]) -> float:
    total_w = sum(w for _, w in pairs)
    if total_w <= 0:
        return 0.0
    return round(sum(v * w for v, w in pairs) / total_w, 2)


def _merge_metrics(weighted_items: list[tuple[dict[str, Any], float]]) -> dict[str, Any]:
    if not weighted_items:
        return {}
    total_words = sum(int(m.get("word_count") or 0) for m, _ in weighted_items)
    total_sents = sum(int(m.get("sentence_count") or 0) for m, _ in weighted_items)
    punct_keys = ("commas", "semicolons", "colons", "parentheses", "em_dashes")
    punct_out = {
        k: _weighted_avg([(float(m.get("punctuation_per_100w", {}).get(k, 0.0)), w) for m, w in weighted_items])
        for k in punct_keys
    }
    hedges: Counter[str] = Counter()
    transitions: Counter[str] = Counter()
    terms: Counter[str] = Counter()
    for m, _ in weighted_items:
        for k, v in (m.get("hedging_counts") or {}).items():
            hedges[k] += int(v)
        for k, v in (m.get("transition_counts") or {}).items():
            transitions[k] += int(v)
        for t in m.get("locked_terms") or []:
            terms[t] += 1

    return {
        "word_count": total_words,
        "sentence_count": total_sents,
        "sentence_len_median": _weighted_avg([(float(m.get("sentence_len_median", 0.0)), w) for m, w in weighted_items]),
        "sentence_len_p25": _weighted_avg([(float(m.get("sentence_len_p25", 0.0)), w) for m, w in weighted_items]),
        "sentence_len_p75": _weighted_avg([(float(m.get("sentence_len_p75", 0.0)), w) for m, w in weighted_items]),
        "sentence_len_std": _weighted_avg([(float(m.get("sentence_len_std", 0.0)), w) for m, w in weighted_items]),
        "paragraph_sentences_median": _weighted_avg(
            [(float(m.get("paragraph_sentences_median", 0.0)), w) for m, w in weighted_items]
        ),
        "active_we_ratio": round(
            _weighted_avg([(float(m.get("active_we_ratio", 0.0)), w) for m, w in weighted_items]), 3
        ),
        "punctuation_per_100w": punct_out,
        "hedging_counts": dict(hedges.most_common(10)),
        "transition_counts": dict(transitions.most_common(10)),
        "locked_terms": [t for t, _ in terms.most_common(15)],
    }


def _recompute_profile(profile: dict[str, Any]) -> dict[str, Any]:
    samples: list[dict[str, Any]] = profile.get("samples", [])
    banned: list[str] = profile.get("banned_phrases") or list(DEFAULT_BANNED_CLICHES)
    disabled_ex: set[str] = set(profile.get("disabled_exemplar_ids") or [])

    overall_items: list[tuple[dict[str, Any], float]] = []
    by_section_items: dict[str, list[tuple[dict[str, Any], float]]] = {}
    exemplar_candidates: dict[str, list[tuple[float, dict[str, Any]]]] = {}
    filtered_flaws: list[dict[str, Any]] = []

    for sample in samples:
        w = float(sample.get("weight", 1.0))
        sec_metrics: dict[str, Any] = sample.get("section_metrics") or {}
        sec_texts: dict[str, str] = sample.get("section_texts") or {}

        for sec, sm in sec_metrics.items():
            if int(sm.get("sentence_count") or 0) == 0:
                continue
            by_section_items.setdefault(sec, []).append((sm, w))
            overall_items.append((sm, w))

        # Flaws detected directly in sample text (overclaims + excluded paragraphs)
        for sec, txt in sec_texts.items():
            for hit in detect_overclaims(txt):
                filtered_flaws.append(
                    {
                        "kind": "overclaiming_filtered",
                        "scope": f"{sample.get('title', 'sample')} ({sec})",
                        "phrase": hit["phrase"],
                        "snippet": hit["snippet"],
                        "message": f"Overclaiming phrase \"{hit['phrase']}\" excluded — never imitated.",
                    }
                )
            paragraphs = [re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n+", txt)]
            for idx, para in enumerate(paragraphs):
                wc = _count_words(para)
                if wc < 35 or wc > 200:
                    continue
                reasons = _paragraph_flaw_reasons(para, banned)
                if reasons:
                    filtered_flaws.append(
                        {
                            "kind": "exemplar_rejected",
                            "scope": f"{sample.get('title', 'sample')} ({sec})",
                            "reasons": reasons,
                            "snippet": para[:160] + ("…" if len(para) > 160 else ""),
                            "message": f"Paragraph skipped from exemplar bank: {', '.join(reasons)}.",
                        }
                    )
                    continue
                ex_id = f"{sample['id']}:{sec}:{idx}"
                if ex_id in disabled_ex:
                    continue
                if 45 <= wc <= 185:
                    exemplar_candidates.setdefault(sec, []).append(
                        (
                            w,
                            {
                                "id": ex_id,
                                "section": sec,
                                "sample_id": sample["id"],
                                "sample_title": sample.get("title", "Sample"),
                                "authorship_tier": sample.get("authorship_tier", "sole_author"),
                                "weight": w,
                                "word_count": wc,
                                "text": para,
                            },
                        )
                    )

    metrics_overall = _merge_metrics(overall_items)
    targets_overall, overall_flaws = clamp_voice_targets(metrics_overall, label="overall")
    filtered_flaws = overall_flaws + filtered_flaws

    metrics_by_section: dict[str, Any] = {}
    targets_by_section: dict[str, Any] = {}
    for sec, items in by_section_items.items():
        merged = _merge_metrics(items)
        metrics_by_section[sec] = merged
        t_sec, sec_flaws = clamp_voice_targets(merged, label=sec)
        targets_by_section[sec] = t_sec
        filtered_flaws.extend(sec_flaws)

    # Keep up to 2 highest-weight clean exemplars per section
    exemplars: dict[str, list[dict[str, Any]]] = {}
    for sec, cands in exemplar_candidates.items():
        cands.sort(key=lambda pair: (-pair[0], abs(pair[1]["word_count"] - 105)))
        exemplars[sec] = [c[1] for c in cands[:2]]

    profile["metrics_overall"] = metrics_overall
    profile["targets_overall"] = targets_overall
    profile["metrics_by_section"] = metrics_by_section
    profile["targets_by_section"] = targets_by_section
    profile["exemplars"] = exemplars
    profile["filtered_out_flaws"] = filtered_flaws[:40]
    return profile


def add_voice_sample(
    data_dir: Path,
    *,
    title: str,
    raw_text: str,
    authorship_tier: str = "sole_author",
    authored_sections: list[str] | None = None,
    source_name: str = "pasted",
) -> tuple[dict[str, Any], dict[str, Any]]:
    tier = authorship_tier if authorship_tier in TIER_WEIGHTS else "sole_author"
    weight = TIER_WEIGHTS[tier]
    all_sections = split_into_sections(raw_text)
    if not all_sections:
        raise ValueError("Sample contains no readable prose after stripping markup.")

    requested = [s.strip().lower() for s in (authored_sections or []) if s.strip()]
    if tier == "first_author_sections" and requested:
        filtered = {k: v for k, v in all_sections.items() if k in requested}
        if not filtered:
            available = ", ".join(sorted(all_sections.keys()))
            raise ValueError(
                f"None of the selected sections ({', '.join(requested)}) were detected. Found: {available}."
            )
        selected_sections = filtered
    else:
        selected_sections = all_sections

    sec_metrics: dict[str, Any] = {}
    total_words = 0
    for sec, txt in selected_sections.items():
        m = compute_prose_metrics(txt)
        if int(m.get("sentence_count") or 0) > 0:
            sec_metrics[sec] = m
            total_words += int(m.get("word_count") or 0)

    if not sec_metrics:
        raise ValueError("Sample did not contain enough complete sentences to profile.")

    sample = {
        "id": str(uuid.uuid4()),
        "title": title.strip() or source_name,
        "source_name": source_name,
        "authorship_tier": tier,
        "weight": weight,
        "authored_sections": sorted(selected_sections.keys()),
        "word_count": total_words,
        "section_metrics": sec_metrics,
        "section_texts": selected_sections,
        "added_at": _utc_now_iso(),
    }

    profile = load_voice_profile(data_dir)
    profile["samples"].append(sample)
    _recompute_profile(profile)
    save_voice_profile(data_dir, profile)
    sync_voice_overlay_skill(data_dir, profile)
    return sample, profile


def remove_voice_sample(data_dir: Path, sample_id: str) -> dict[str, Any]:
    profile = load_voice_profile(data_dir)
    before = len(profile["samples"])
    profile["samples"] = [s for s in profile["samples"] if s.get("id") != sample_id]
    if len(profile["samples"]) == before:
        raise KeyError(f"Voice sample not found: {sample_id}")
    _recompute_profile(profile)
    save_voice_profile(data_dir, profile)
    sync_voice_overlay_skill(data_dir, profile)
    return profile


def update_voice_preferences(
    data_dir: Path,
    *,
    enabled: bool | None = None,
    custom_rules: list[str] | None = None,
    banned_phrases: list[str] | None = None,
    locked_terms: list[str] | None = None,
    disabled_exemplar_ids: list[str] | None = None,
) -> dict[str, Any]:
    profile = load_voice_profile(data_dir)
    if enabled is not None:
        profile["enabled"] = bool(enabled)
    if custom_rules is not None:
        profile["custom_rules"] = [r.strip() for r in custom_rules if r and r.strip()]
    if banned_phrases is not None:
        profile["banned_phrases"] = [p.strip() for p in banned_phrases if p and p.strip()]
    if locked_terms is not None:
        profile["locked_terms"] = [t.strip() for t in locked_terms if t and t.strip()]
    if disabled_exemplar_ids is not None:
        profile["disabled_exemplar_ids"] = [x.strip() for x in disabled_exemplar_ids if x and x.strip()]
    _recompute_profile(profile)
    save_voice_profile(data_dir, profile)
    sync_voice_overlay_skill(data_dir, profile)
    return profile


def render_voice_skill_markdown(profile: dict[str, Any]) -> str:
    """Render the auto-synced `lab:my-author-voice` overlay skill (precedence 50)."""
    lines: list[str] = [
        "---",
        "name: my-author-voice",
        "description: Auto-generated Science-First personal writing style profile built from authorship-weighted samples and human edit diffs. Precedence 50 lab overlay for drafting.",
        "domain: general",
        "phase: drafting",
        "rigidity: hybrid",
        "---",
        "",
        "# My Author Voice Profile (Science-First)",
        "",
        "## Mandatory Precedence (Never Compromise Science)",
        "1. **Scientific accuracy & statistical completeness** (exact N, effect sizes, CIs, p-values, assumptions, limitations, reporting checklists) ALWAYS override personal style.",
        "2. **Grammar, clarity, and honest ICMJE AI-use disclosure** ALWAYS override flawed habits from past drafts.",
        "3. **Personal voice targets & clean exemplars below** apply ONLY where Priorities 1 and 2 remain intact.",
        "",
    ]

    t = profile.get("targets_overall") or {}
    if t and int(t.get("sentence_count") or 0) > 0:
        lines.extend(
            [
                "## Clamped Stylometric Targets (Overall)",
                f"- **Sentence length median:** {t.get('sentence_len_median')} words (IQR {t.get('sentence_len_p25')}–{t.get('sentence_len_p75')}, burstiness SD {t.get('sentence_len_std')})",
                f"- **Paragraph length median:** {t.get('paragraph_sentences_median')} sentences",
                f"- **Active first-person ('we/our') ratio:** {round(float(t.get('active_we_ratio', 0.0)) * 100)}%",
            ]
        )
        hedges = list((t.get("hedging_counts") or {}).keys())[:6]
        trans = list((t.get("transition_counts") or {}).keys())[:6]
        if hedges:
            lines.append(f"- **Preferred valid epistemic hedges:** {', '.join(hedges)}")
        if trans:
            lines.append(f"- **Preferred transitions:** {', '.join(trans)}")
        lines.append("")

    locked = list(profile.get("locked_terms") or [])
    if locked:
        lines.append(f"## Locked Terminology\n- {', '.join(locked)}\n")

    banned = list(profile.get("banned_phrases") or [])
    if banned:
        lines.append(f"## Avoid / Banned Clichés\n- {', '.join(banned)}\n")

    custom = list(profile.get("custom_rules") or [])
    learned = list(profile.get("learned_rules") or [])
    if custom or learned:
        lines.append("## Author Rules & Learned Edit Preferences")
        for r in custom:
            lines.append(f"- {r}")
        for lr in learned:
            rule_txt = lr.get("rule") if isinstance(lr, dict) else str(lr)
            if rule_txt:
                lines.append(f"- [learned] {rule_txt}")
        lines.append("")

    flaws = list(profile.get("filtered_out_flaws") or [])
    if flaws:
        lines.append("## DO NOT COPY (Filtered Out by Science-First Guardrail)")
        for f in flaws[:8]:
            lines.append(f"- {f.get('message', '')}")
        lines.append("")

    exemplars: dict[str, list[dict[str, Any]]] = profile.get("exemplars") or {}
    if exemplars:
        lines.append("## Verified Clean Section Exemplars (Match Cadence, Never Copy Facts)")
        for sec, ex_list in exemplars.items():
            if not ex_list:
                continue
            lines.append(f"### {sec.title()}")
            for ex in ex_list[:2]:
                lines.append(f"> {ex.get('text', '')}")
                lines.append("")

    return "\n".join(lines).strip() + "\n"


def sync_voice_overlay_skill(data_dir: Path, profile: dict[str, Any]) -> Path | None:
    """Write or remove `<data_dir>/custom_skills/my-author-voice/SKILL.md`."""
    sk_path = voice_skill_path(data_dir)
    has_content = bool(
        profile.get("samples")
        or profile.get("custom_rules")
        or profile.get("learned_rules")
    )
    if not profile.get("enabled", True) or not has_content:
        if sk_path.exists():
            sk_path.unlink()
        return None
    sk_path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(sk_path, render_voice_skill_markdown(profile))
    return sk_path


def _run_git(project_root: Path, args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(project_root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=15,
        check=False,
    )


def extract_human_edit_diffs(project_roots: list[tuple[str, Path]], *, max_commits: int = 25) -> dict[str, Any]:
    """PRELUDE/CIPHER-inspired learner: inspect `ORS-Agent-Role: human` git commits for style rules."""
    word_swaps: Counter[tuple[str, str]] = Counter()
    removed_openers: Counter[str] = Counter()
    len_deltas: list[float] = []
    voice_shifts: Counter[str] = Counter()
    snippets: list[dict[str, str]] = []
    commits_scanned = 0
    files_scanned = 0
    prose_exts = {".md", ".tex", ".txt"}

    for slug, root in project_roots:
        if not (root / ".git").exists():
            continue
        fmt = "%H%x1f%(trailers:key=ORS-Agent-Role,valueonly,separator=%x20)%x1f%P%x1e"
        log = _run_git(root, ["log", f"-n{max_commits}", f"--format={fmt}"])
        if log.returncode != 0:
            continue
        for rec in log.stdout.split("\x1e"):
            parts = rec.strip().split("\x1f")
            if len(parts) < 3:
                continue
            sha, role, parents = parts[0].strip(), parts[1].strip(), parts[2].strip()
            if role.lower() != "human" or not parents:
                continue
            parent = parents.split()[0]
            commits_scanned += 1

            stat = _run_git(root, ["diff-tree", "--no-commit-id", "--name-only", "-r", sha])
            if stat.returncode != 0:
                continue
            for rel in stat.stdout.splitlines():
                rel = rel.strip()
                if not rel or Path(rel).suffix.lower() not in prose_exts:
                    continue
                if not any(rel.startswith(pref) for pref in ("manuscript/", "notes/", "protocol/", "literature/", "briefs/")):
                    continue
                old_res = _run_git(root, ["show", f"{parent}:{rel}"])
                new_res = _run_git(root, ["show", f"{sha}:{rel}"])
                if old_res.returncode != 0 or new_res.returncode != 0:
                    continue
                files_scanned += 1
                old_txt = old_res.stdout
                new_txt = new_res.stdout
                old_m = compute_prose_metrics(old_txt)
                new_m = compute_prose_metrics(new_txt)
                if old_m["sentence_count"] > 0 and new_m["sentence_count"] > 0:
                    len_deltas.append(float(new_m["sentence_len_median"]) - float(old_m["sentence_len_median"]))
                    ratio_delta = float(new_m["active_we_ratio"]) - float(old_m["active_we_ratio"])
                    if ratio_delta >= 0.15:
                        voice_shifts["more_active"] += 1
                    elif ratio_delta <= -0.15:
                        voice_shifts["more_passive"] += 1

                # Inspect changed lines for lexical swaps & removed openers
                diff_lines = list(
                    difflib.unified_diff(
                        old_txt.splitlines(),
                        new_txt.splitlines(),
                        n=0,
                    )
                )
                removed = [ln[1:].strip() for ln in diff_lines if ln.startswith("-") and not ln.startswith("---")]
                added = [ln[1:].strip() for ln in diff_lines if ln.startswith("+") and not ln.startswith("+++")]
                for rm, ad in zip(removed, added, strict=False):
                    if not rm or not ad or rm == ad:
                        continue
                    # Skip edits that introduce overclaims (Science-First filter!)
                    if detect_overclaims(ad):
                        continue
                    if len(snippets) < 8:
                        snippets.append({"project": slug, "file": rel, "before": rm[:180], "after": ad[:180]})

                    for opener in ("Notably,", "Importantly,", "Furthermore,", "Moreover,", "Interestingly,", "It is worth noting that"):
                        if opener.lower() in rm.lower() and opener.lower() not in ad.lower():
                            removed_openers[opener.rstrip(",")] += 1

                    # Detect single-word substitutions
                    rw = [w.lower() for w in re.findall(r"\b[a-zA-Z]{3,}\b", rm)]
                    aw = [w.lower() for w in re.findall(r"\b[a-zA-Z]{3,}\b", ad)]
                    sm = difflib.SequenceMatcher(None, rw, aw)
                    for tag, i1, i2, j1, j2 in sm.get_opcodes():
                        if tag == "replace" and (i2 - i1) == 1 and (j2 - j1) == 1:
                            src_w, dst_w = rw[i1], aw[j1]
                            if src_w != dst_w and src_w not in _STOPWORDS and dst_w not in _STOPWORDS:
                                word_swaps[(src_w, dst_w)] += 1

    rules: list[dict[str, Any]] = []
    if len_deltas:
        avg_delta = sum(len_deltas) / len(len_deltas)
        if avg_delta <= -2.5:
            rules.append(
                {
                    "id": "len_tighten",
                    "kind": "sentence_length",
                    "rule": f"Tighten draft sentences by ~{abs(avg_delta):.1f} words on average (human edits consistently shorten AI prose).",
                    "evidence_count": len(len_deltas),
                }
            )
        elif avg_delta >= 2.5:
            rules.append(
                {
                    "id": "len_expand",
                    "kind": "sentence_length",
                    "rule": f"Combine overly choppy sentences (~+{avg_delta:.1f} words, clamped within 12–24 word median).",
                    "evidence_count": len(len_deltas),
                }
            )

    if voice_shifts["more_active"] > voice_shifts["more_passive"] and voice_shifts["more_active"] >= 1:
        rules.append(
            {
                "id": "voice_active",
                "kind": "voice_shift",
                "rule": "Prefer active first-person ('We evaluated', 'We observed') over passive constructions.",
                "evidence_count": voice_shifts["more_active"],
            }
        )
    elif voice_shifts["more_passive"] > voice_shifts["more_active"] and voice_shifts["more_passive"] >= 1:
        rules.append(
            {
                "id": "voice_passive",
                "kind": "voice_shift",
                "rule": "Prefer concise passive voice in procedural/reporting passages where subject agency is secondary.",
                "evidence_count": voice_shifts["more_passive"],
            }
        )

    for opener, cnt in removed_openers.most_common(5):
        rules.append(
            {
                "id": f"drop_opener_{opener.lower().replace(' ', '_')}",
                "kind": "removed_opener",
                "rule": f"Avoid filler sentence opener '{opener},' (removed in {cnt} edit(s)).",
                "evidence_count": cnt,
            }
        )

    for (src_w, dst_w), cnt in word_swaps.most_common(6):
        rules.append(
            {
                "id": f"swap_{src_w}_{dst_w}",
                "kind": "lexical_swap",
                "rule": f"Prefer '{dst_w}' over '{src_w}' ({cnt} human replacement(s)).",
                "evidence_count": cnt,
            }
        )

    return {
        "commits_scanned": commits_scanned,
        "files_scanned": files_scanned,
        "candidate_rules": rules,
        "diff_snippets": snippets,
    }


def apply_learned_rules(data_dir: Path, new_rules: list[dict[str, Any]]) -> dict[str, Any]:
    profile = load_voice_profile(data_dir)
    existing = {str(r.get("id")): r for r in (profile.get("learned_rules") or []) if isinstance(r, dict)}
    for r in new_rules:
        rid = str(r.get("id") or uuid.uuid4())
        existing[rid] = {
            "id": rid,
            "kind": str(r.get("kind") or "style"),
            "rule": str(r.get("rule") or "").strip(),
            "evidence_count": int(r.get("evidence_count") or 1),
            "applied_at": _utc_now_iso(),
        }
    profile["learned_rules"] = [v for v in existing.values() if v.get("rule")]
    save_voice_profile(data_dir, profile)
    sync_voice_overlay_skill(data_dir, profile)
    return profile


def compare_draft_to_voice(text: str, voice_profile: dict[str, Any]) -> dict[str, Any]:
    """Compare a draft manuscript or excerpt against the clamped author voice targets."""
    draft_metrics = compute_prose_metrics(text)
    targets = voice_profile.get("targets_overall") or {}
    findings: list[dict[str, Any]] = []
    score = 100.0

    # Science-First: flag overclaiming regardless of voice
    overclaims = detect_overclaims(text)
    for hit in overclaims:
        findings.append(
            {
                "kind": "overclaiming_detected",
                "severity": "medium",
                "phrase": hit["phrase"],
                "detail": f"Potential overclaim '{hit['phrase']}' detected — soften to evidence-calibrated phrasing.",
            }
        )
        score -= 8.0

    # Banned cliches
    banned = voice_profile.get("banned_phrases") or []
    low = text.lower()
    cliche_hits = [ph for ph in banned if ph.strip() and ph.strip().lower() in low]
    if cliche_hits:
        findings.append(
            {
                "kind": "voice_cliche_drift",
                "severity": "low",
                "phrases": cliche_hits[:6],
                "detail": f"Avoided filler/cliché phrases present: {', '.join(cliche_hits[:6])}.",
            }
        )
        score -= min(18.0, 4.0 * len(cliche_hits))

    if targets and int(targets.get("sentence_count") or 0) > 0 and int(draft_metrics.get("sentence_count") or 0) >= 3:
        d_med = float(draft_metrics["sentence_len_median"])
        t_med = float(targets["sentence_len_median"])
        if abs(d_med - t_med) > 4.5:
            direction = "longer" if d_med > t_med else "shorter"
            findings.append(
                {
                    "kind": "voice_sentence_length_drift",
                    "severity": "info",
                    "draft_value": d_med,
                    "target_value": t_med,
                    "detail": f"Draft median sentence length ({d_med:.1f}w) is {direction} than your clamped target ({t_med:.1f}w).",
                }
            )
            score -= min(22.0, abs(d_med - t_med) * 2.2)

        d_std = float(draft_metrics["sentence_len_std"])
        t_std = float(targets["sentence_len_std"])
        if t_std >= 5.0 and d_std < 3.5:
            findings.append(
                {
                    "kind": "voice_burstiness_flat",
                    "severity": "info",
                    "draft_value": d_std,
                    "target_value": t_std,
                    "detail": f"Sentence rhythm is unusually uniform (SD {d_std:.1f} vs target {t_std:.1f}).",
                }
            )
            score -= 10.0

        d_act = float(draft_metrics["active_we_ratio"])
        t_act = float(targets["active_we_ratio"])
        if abs(d_act - t_act) > 0.30:
            findings.append(
                {
                    "kind": "voice_active_ratio_drift",
                    "severity": "info",
                    "draft_value": d_act,
                    "target_value": t_act,
                    "detail": f"Active 'we/our' ratio ({round(d_act * 100)}%) drifts from your baseline ({round(t_act * 100)}%).",
                }
            )
            score -= 10.0

    return {
        "alignment_score": max(0, min(100, round(score))),
        "draft_metrics": draft_metrics,
        "target_metrics": targets,
        "findings": findings,
    }


def public_voice_profile_view(data_dir: Path, profile: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return UI-safe voice profile payload (strips bulky raw `section_texts` from samples)."""
    p = profile if profile is not None else load_voice_profile(data_dir)
    slim_samples = [
        {k: v for k, v in s.items() if k != "section_texts"}
        for s in (p.get("samples") or [])
    ]
    sk_path = voice_skill_path(data_dir)
    return {
        **p,
        "samples": slim_samples,
        "skill_synced": sk_path.is_file(),
        "skill_path": str(sk_path),
    }
