"""Deterministic zero-LLM extractor for Submission Portal Copy-Paste Kit fields."""

from __future__ import annotations

import html
import re
from pathlib import Path
from typing import Any, Literal

import yaml

from openresearchstudio.studio.journals import load_journals

SourceKind = Literal["latex", "markdown", "plain"]

# Internal OpenResearchStudio numeric provenance markers (mirroring auditors/numeric_diff.py)
_HTML_ORS_NUM_RE = re.compile(
    r"<!--\s*ors-num:\s*[^>]*-->\s*([+-]?\d+(?:\.\d+)?)\s*<!--\s*/ors-num\s*-->",
    re.S | re.I,
)
_HTML_ORS_STRAY_RE = re.compile(r"<!--\s*/?ors-num\b[^>]*-->", re.I)
_LATEX_ORS_NUM_CMD_RE = re.compile(r"\\orsnum\{[^{}]*\}\{([^{}]*)\}")
_LATEX_ORS_NUM_CMT_RE = re.compile(r"(?m)(?<!\\)[ \t]*%\s*ors-num:[^\n]*$")

_YAML_FRONTMATTER_RE = re.compile(r"\A---\s*\n(.*?)\n---\s*\n", re.S)
_LATEX_ENV_ABSTRACT_RE = re.compile(r"\\begin\{abstract\}(.*?)\\end\{abstract\}", re.S | re.I)
_LATEX_ENV_KEYWORDS_RE = re.compile(r"\\begin\{keywords?\}(.*?)\\end\{keywords?\}", re.S | re.I)
_MD_HEADING_RE = re.compile(r"(?m)^(#{1,6})\s+(.+?)\s*$")
_LATEX_SECTION_RE = re.compile(
    r"(?m)\\(?:section|subsection|subsubsection|paragraph)\*?\{([^{}]+)\}"
)

_DECLARATION_SPECS: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    (
        "ethics",
        "Ethics / IRB / Animal Care",
        re.compile(r"\b(ethics|irb|institutional\s+review|ethical\s+approval|iacuc|animal\s+care|declaration\s+of\s+helsinki)\b", re.I),
    ),
    (
        "funding",
        "Funding",
        re.compile(r"\b(funding|financial\s+support|grants?)\b", re.I),
    ),
    (
        "data_code_availability",
        "Data & Code Availability",
        re.compile(r"\b(data(?:\s+and\s+code)?\s+availability|code\s+availability|availability\s+of\s+data)\b", re.I),
    ),
    (
        "ai_use_disclosure",
        "ICMJE AI-Use Disclosure",
        re.compile(r"\b(ai[- ]use|generative\s+ai|ai[- ]assisted|artificial\s+intelligence.*disclosure|icmje)\b", re.I),
    ),
    (
        "competing_interests",
        "Competing / Conflicts of Interest",
        re.compile(r"\b(competing\s+interests?|conflicts?\s+of\s+interest|financial\s+disclosures?)\b", re.I),
    ),
    (
        "author_contributions",
        "Author Contributions",
        re.compile(r"\b(author\s+contributions?|credit\s+authorship)\b", re.I),
    ),
    (
        "acknowledgments",
        "Acknowledgments",
        re.compile(r"\b(acknowledg(?:e)?ments?)\b", re.I),
    ),
)

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
_ORCID_RE = re.compile(r"\b(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\b")


def strip_ors_markers(text: str) -> str:
    """Strip internal ORS numeric provenance markers while keeping the underlying numbers."""
    if not text:
        return ""
    cleaned = _HTML_ORS_NUM_RE.sub(r"\1", text)
    cleaned = _HTML_ORS_STRAY_RE.sub("", cleaned)
    cleaned = _LATEX_ORS_NUM_CMD_RE.sub(r"\1", cleaned)
    cleaned = _LATEX_ORS_NUM_CMT_RE.sub("", cleaned)
    return cleaned


def count_abstract_words(text: str) -> int:
    """Count abstract words deterministically (ignoring ORS markers & LaTeX comments)."""
    if not text:
        return 0
    cleaned = strip_ors_markers(text)
    cleaned = _strip_latex_comments(cleaned)
    cleaned = re.sub(r"\\[a-zA-Z]+\{([^}]*)\}", r"\1", cleaned)
    cleaned = re.sub(r"\\[a-zA-Z]+", " ", cleaned)
    return len(re.findall(r"[A-Za-z0-9'-]+", cleaned))


def _is_safe_project_file(path: Path, project_root: Path) -> bool:
    """Reject symlinks and verify resolved path remains strictly inside `project_root`."""
    try:
        root_resolved = project_root.resolve()
        if path.is_symlink() or not path.is_file():
            return False
        resolved = path.resolve()
        return resolved.is_relative_to(root_resolved)
    except OSError:
        return False


def _extract_balanced_command(text: str, cmd: str, *, skip_optional: bool = True) -> tuple[str | None, str | None]:
    """Extract `(optional_arg, brace_arg)` for LaTeX `\\cmd[opt]{arg}` with balanced braces."""
    pat = re.compile(rf"\\{re.escape(cmd)}\*?(?![A-Za-z])\s*")
    m = pat.search(text)
    if not m:
        return None, None
    pos = m.end()
    opt_arg: str | None = None
    if pos < len(text) and text[pos] == "[":
        depth = 0
        start = pos + 1
        while pos < len(text):
            ch = text[pos]
            if ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    opt_arg = text[start:pos].strip()
                    pos += 1
                    break
            pos += 1
        while pos < len(text) and text[pos].isspace():
            pos += 1
        if not skip_optional and opt_arg is not None and (pos >= len(text) or text[pos] != "{"):
            return opt_arg, None

    if pos >= len(text) or text[pos] != "{":
        return opt_arg, None

    depth = 0
    start = pos + 1
    while pos < len(text):
        ch = text[pos]
        if ch == "\\" and pos + 1 < len(text):
            pos += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return opt_arg, text[start:pos].strip()
        pos += 1
    return opt_arg, None


def _strip_latex_comments(text: str) -> str:
    lines: list[str] = []
    for line in text.splitlines():
        out_chars: list[str] = []
        i = 0
        while i < len(line):
            if line[i] == "\\" and i + 1 < len(line):
                out_chars.append(line[i : i + 2])
                i += 2
                continue
            if line[i] == "%":
                break
            out_chars.append(line[i])
            i += 1
        lines.append("".join(out_chars))
    return "\n".join(lines)


def _normalize_whitespace(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _latex_to_plain(text: str) -> str:
    s = strip_ors_markers(text)
    s = _strip_latex_comments(s)
    s = s.replace("\\\\", "\n")
    s = s.replace("~", " ")
    s = s.replace(r"\%", "%").replace(r"\&", "&").replace(r"\_", "_").replace(r"\#", "#").replace(r"\$", "$")
    s = re.sub(r"\\(?:cite|citep|citet|ref|eqref|label)\*?\{[^}]*\}", "", s)
    s = re.sub(r"\\url\{([^}]*)\}", r"\1", s)
    s = re.sub(r"\\href\{[^}]*\}\{([^}]*)\}", r"\1", s)
    s = re.sub(r"\\footnote\{([^}]*)\}", r" (\1)", s)
    for _ in range(4):
        updated = re.sub(
            r"\\(?:textbf|textit|emph|texttt|textrm|textsf|textsc|text|mathrm|mathbf|mathit|underline|textsuperscript|textsubscript)\{([^{}]*)\}",
            r"\1",
            s,
        )
        if updated == s:
            break
        s = updated
    s = re.sub(r"\\[a-zA-Z]+\*?\s*", "", s)
    s = s.replace("{", "").replace("}", "")
    s = re.sub(r"[ \t]{2,}", " ", s)
    return _normalize_whitespace(s)


def _markdown_to_plain(text: str) -> str:
    s = strip_ors_markers(text)
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    s = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"__([^_]+)__", r"\1", s)
    s = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", s)
    s = re.sub(r"(?<!_)_([^_\n]+)_(?!_)", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"(?m)^#{1,6}\s+", "", s)
    return _normalize_whitespace(s)


def _escape_latex_text(text: str) -> str:
    replacements = (
        ("\\", r"\textbackslash{}"),
        ("&", r"\&"),
        ("%", r"\%"),
        ("$", r"\$"),
        ("#", r"\#"),
        ("_", r"\_"),
        ("{", r"\{"),
        ("}", r"\}"),
    )
    out = text
    for old, new in replacements:
        out = out.replace(old, new)
    return out


def _markdown_to_latex(text: str) -> str:
    s = strip_ors_markers(text)
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    # Tokenize inline bold/italic/code before escaping special LaTeX chars
    tokens: list[tuple[str, str]] = []

    def _stash(kind: str, val: str) -> str:
        idx = len(tokens)
        tokens.append((kind, val))
        return f"\x00TOK{idx}\x00"

    s = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", lambda m: m.group(1), s)
    s = re.sub(r"\*\*([^*]+)\*\*", lambda m: _stash("b", m.group(1)), s)
    s = re.sub(r"__([^_]+)__", lambda m: _stash("b", m.group(1)), s)
    s = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", lambda m: _stash("i", m.group(1)), s)
    s = re.sub(r"`([^`]+)`", lambda m: _stash("c", m.group(1)), s)
    s = _escape_latex_text(s)
    for idx, (kind, val) in enumerate(tokens):
        escaped = _escape_latex_text(val)
        if kind == "b":
            rep = rf"\textbf{{{escaped}}}"
        elif kind == "i":
            rep = rf"\textit{{{escaped}}}"
        else:
            rep = rf"\texttt{{{escaped}}}"
        s = s.replace(f"\x00TOK{idx}\x00", rep)
    return _normalize_whitespace(s)


def _inline_markup_to_safe_html(text: str, *, source_kind: SourceKind) -> str:
    """Escape ALL content first, then promote safe inline formatting tags only."""
    cleaned = strip_ors_markers(text)
    if source_kind == "markdown":
        cleaned = re.sub(r"<!--.*?-->", "", cleaned, flags=re.S)
    elif source_kind == "latex":
        cleaned = _strip_latex_comments(cleaned)
        cleaned = cleaned.replace("\\\\", "\n").replace("~", " ")
        cleaned = cleaned.replace(r"\%", "%").replace(r"\&", "&").replace(r"\_", "_").replace(r"\#", "#").replace(r"\$", "$")
        cleaned = re.sub(r"\\(?:cite|citep|citet|ref|eqref|label)\*?(?:\[[^\]]*\])?\{[^}]*\}", "", cleaned)
        cleaned = re.sub(r"\\url\{([^}]*)\}", r"\1", cleaned)
        cleaned = re.sub(r"\\href\{[^}]*\}\{([^}]*)\}", r"\1", cleaned)

    # Escape FIRST so zero raw HTML can survive into contentEditable/clipboard
    safe = html.escape(cleaned, quote=True)

    if source_kind == "latex":
        tag_map = (
            ("textbf", "strong"),
            ("mathbf", "strong"),
            ("textit", "em"),
            ("emph", "em"),
            ("mathit", "em"),
            ("textsuperscript", "sup"),
            ("textsubscript", "sub"),
            ("texttt", "code"),
        )
        for _ in range(3):
            prev = safe
            for lcmd, htag in tag_map:
                safe = re.sub(
                    rf"\\{lcmd}\{{([^{{}}]*)\}}",
                    rf"<{htag}>\1</{htag}>",
                    safe,
                )
            if safe == prev:
                break
        safe = re.sub(r"\\(?:text|textrm|textsf|textsc|mathrm|underline)\{([^{}]*)\}", r"\1", safe)
        safe = re.sub(r"\\[a-zA-Z]+\*?\s*", "", safe)
        safe = safe.replace("{", "").replace("}", "")
    elif source_kind == "markdown":
        safe = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", safe)
        safe = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", safe)
        safe = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", safe)
        safe = re.sub(r"__([^_]+)__", r"<strong>\1</strong>", safe)
        safe = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<em>\1</em>", safe)
        safe = re.sub(r"`([^`]+)`", r"<code>\1</code>", safe)

    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", safe) if p.strip()]
    if not paragraphs:
        return ""
    return "".join(f"<p>{p.replace(chr(10), '<br>')}</p>" for p in paragraphs)


def build_field_formats(raw_text: str, *, source_kind: SourceKind = "plain") -> dict[str, str]:
    """Return marker-free `{plain, html, latex}` copy formats for one field."""
    cleaned = strip_ors_markers(raw_text or "").strip()
    if not cleaned:
        return {"plain": "", "html": "", "latex": ""}
    if source_kind == "latex":
        plain = _latex_to_plain(cleaned)
        latex = _normalize_whitespace(_strip_latex_comments(cleaned))
    elif source_kind == "markdown":
        plain = _markdown_to_plain(cleaned)
        latex = _markdown_to_latex(cleaned)
    else:
        plain = _normalize_whitespace(cleaned)
        latex = _escape_latex_text(plain)
    rich_html = _inline_markup_to_safe_html(cleaned, source_kind=source_kind)
    return {"plain": plain, "html": rich_html, "latex": latex}


def _parse_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    m = _YAML_FRONTMATTER_RE.match(text)
    if not m:
        return {}, text
    try:
        loaded = yaml.safe_load(m.group(1))
        meta = loaded if isinstance(loaded, dict) else {}
    except Exception:
        meta = {}
    return meta, text[m.end() :]


def _read_text_safe(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return ""


def _discover_manuscript_files(project_root: Path) -> list[tuple[Path, SourceKind]]:
    ms_dir = project_root / "manuscript"
    if not ms_dir.exists():
        return []
    priority_tex = ("main.tex", "manuscript.tex", "paper.tex")
    priority_md = ("main.md", "manuscript.md", "draft.md", "paper.md")
    excluded_substrings = ("checklist", "cover_letter", "cover-letter", "response")

    all_files = [
        p
        for p in sorted(ms_dir.rglob("*"))
        if _is_safe_project_file(p, project_root)
        and p.suffix.lower() in {".tex", ".md"}
        and "template" not in p.relative_to(ms_dir).parts
        and not any(s in p.name.lower() for s in excluded_substrings)
    ]

    ordered: list[tuple[Path, SourceKind]] = []
    seen: set[Path] = set()

    for name in priority_tex:
        cand = ms_dir / name
        if cand in all_files and cand not in seen:
            ordered.append((cand, "latex"))
            seen.add(cand)
    for p in all_files:
        if p.suffix.lower() == ".tex" and p not in seen:
            ordered.append((p, "latex"))
            seen.add(p)
    for name in priority_md:
        cand = ms_dir / name
        if cand in all_files and cand not in seen:
            ordered.append((cand, "markdown"))
            seen.add(cand)
    for p in all_files:
        if p.suffix.lower() == ".md" and p not in seen:
            ordered.append((p, "markdown"))
            seen.add(p)
    return ordered


def _extract_markdown_sections(body: str) -> list[tuple[str, str]]:
    matches = list(_MD_HEADING_RE.finditer(body))
    sections: list[tuple[str, str]] = []
    for idx, m in enumerate(matches):
        heading = m.group(2).strip()
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(body)
        content = body[start:end].strip()
        if heading and content:
            sections.append((heading, content))
    return sections


def _extract_latex_sections(text: str) -> list[tuple[str, str]]:
    no_comments = _strip_latex_comments(text)
    matches = list(_LATEX_SECTION_RE.finditer(no_comments))
    sections: list[tuple[str, str]] = []
    for idx, m in enumerate(matches):
        heading = m.group(1).strip()
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(no_comments)
        content = no_comments[start:end].strip()
        # Trim trailing \end{document} or \bibliography
        content = re.split(r"\\(?:end\{document\}|bibliography\{|printbibliography)", content, maxsplit=1)[0].strip()
        if heading and content:
            sections.append((heading, content))
    return sections


def _extract_authors_from_cff(project_root: Path) -> list[dict[str, Any]]:
    for rel in ("CITATION.cff", "manuscript/CITATION.cff", "submission/CITATION.cff"):
        p = project_root / rel
        if not _is_safe_project_file(p, project_root):
            continue
        try:
            data = yaml.safe_load(_read_text_safe(p))
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        raw_authors = data.get("authors")
        if not isinstance(raw_authors, list):
            continue
        parsed: list[dict[str, Any]] = []
        for a in raw_authors:
            if not isinstance(a, dict):
                continue
            given = str(a.get("given-names") or "").strip()
            family = str(a.get("family-names") or "").strip()
            name = str(a.get("name") or f"{given} {family}".strip()).strip()
            if not name:
                continue
            parsed.append(
                {
                    "name": name,
                    "affiliation": str(a.get("affiliation") or "").strip(),
                    "orcid": str(a.get("orcid") or "").strip(),
                    "email": str(a.get("email") or "").strip(),
                    "corresponding": bool(a.get("corresponding", False)),
                }
            )
        if parsed:
            return parsed
    return []


def _extract_authors_from_yaml(raw_authors: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_authors, list):
        return []
    parsed: list[dict[str, Any]] = []
    for a in raw_authors:
        if isinstance(a, str) and a.strip():
            parsed.append({"name": a.strip(), "affiliation": "", "orcid": "", "email": "", "corresponding": False})
        elif isinstance(a, dict):
            name = str(a.get("name") or f"{a.get('given', '')} {a.get('family', '')}".strip()).strip()
            if not name:
                continue
            parsed.append(
                {
                    "name": name,
                    "affiliation": str(a.get("affiliation") or "").strip(),
                    "orcid": str(a.get("orcid") or "").strip(),
                    "email": str(a.get("email") or "").strip(),
                    "corresponding": bool(a.get("corresponding", False)),
                }
            )
    return parsed


def _extract_authors_from_latex(raw: str) -> list[dict[str, Any]]:
    cleaned = _strip_latex_comments(raw)
    affils: dict[str, str] = {}
    for m in re.finditer(r"\\affil(?:\[([^\]]*)\])?\{([^{}]*)\}", cleaned):
        key = (m.group(1) or "").strip() or str(len(affils) + 1)
        affils[key] = _latex_to_plain(m.group(2))

    _, author_block = _extract_balanced_command(cleaned, "author")
    if not author_block:
        return []

    parts = re.split(r"\\and\b", author_block) if re.search(r"\\and\b", author_block) else re.split(r",(?![^{]*\})", author_block)
    parsed: list[dict[str, Any]] = []
    for part in parts:
        chunk = part.strip()
        if not chunk:
            continue
        email_m = _EMAIL_RE.search(chunk)
        orcid_m = _ORCID_RE.search(chunk)
        sup_m = re.search(r"\\textsuperscript\{([^}]*)\}|\^\{?([0-9,*]+)\}?", chunk)
        aff_str = ""
        if sup_m:
            keys = [k.strip() for k in (sup_m.group(1) or sup_m.group(2) or "").split(",") if k.strip()]
            aff_str = "; ".join(affils[k] for k in keys if k in affils)
        elif len(affils) == 1:
            aff_str = next(iter(affils.values()))
        corr = bool(re.search(r"\*|\\corresp|\\thanks\{[^}]*correspond", chunk, re.I))
        name = re.sub(r"\\(?:thanks|email|orcid|affil|institute|textsuperscript)\{[^}]*\}", "", chunk)
        name = re.sub(r"\^\{?[^}\s]+\}?", "", name)
        name = _latex_to_plain(name)
        name = _EMAIL_RE.sub("", name)
        name = re.sub(r"[<>]", "", name)
        name = re.sub(r"\s*\*+\s*", " ", name).strip(" ,;")
        if not name:
            continue
        parsed.append(
            {
                "name": name,
                "affiliation": aff_str,
                "orcid": orcid_m.group(1) if orcid_m else "",
                "email": email_m.group(0) if email_m else "",
                "corresponding": corr,
            }
        )
    return parsed


def _format_authors_block(authors: list[dict[str, Any]]) -> dict[str, str]:
    if not authors:
        return {"plain": "", "html": "", "latex": ""}
    plain_lines: list[str] = []
    latex_lines: list[str] = []
    for a in authors:
        bits = [a["name"] + ("*" if a.get("corresponding") else "")]
        if a.get("affiliation"):
            bits.append(f"({a['affiliation']})")
        if a.get("email"):
            bits.append(f"<{a['email']}>")
        if a.get("orcid"):
            bits.append(f"ORCID: {a['orcid']}")
        plain_lines.append(" ".join(bits))
        latex_bits = [_escape_latex_text(a["name"]) + (r"$^*$" if a.get("corresponding") else "")]
        if a.get("affiliation"):
            latex_bits.append(rf" ({_escape_latex_text(a['affiliation'])})")
        latex_lines.append("".join(latex_bits))
    plain_txt = "\n".join(plain_lines)
    html_txt = "".join(f"<p>{html.escape(line, quote=True)}</p>" for line in plain_lines)
    latex_txt = r" \and ".join(latex_lines)
    return {"plain": plain_txt, "html": html_txt, "latex": latex_txt}


def _parse_keywords_list(raw: Any, source_kind: SourceKind = "plain") -> list[str]:
    if isinstance(raw, list):
        return [strip_ors_markers(str(k)).strip() for k in raw if strip_ors_markers(str(k)).strip()]
    if not isinstance(raw, str):
        return []
    prepared = re.sub(r"\\sep\b", ", ", raw) if source_kind == "latex" else raw
    text = _latex_to_plain(prepared) if source_kind == "latex" else _markdown_to_plain(prepared)
    text = re.sub(r"^(?:keywords?|index\s+terms?)\s*:\s*", "", text, flags=re.I).strip()
    parts = re.split(r"[;,\n]+|\u00b7", text)
    return [p.strip(" .") for p in parts if p.strip(" .")]


def _format_keywords_block(items: list[str]) -> dict[str, str]:
    if not items:
        return {"plain": "", "html": "", "latex": ""}
    plain_txt = ", ".join(items)
    html_txt = f"<p>{html.escape(plain_txt, quote=True)}</p>"
    latex_txt = rf"\keywords{{{', '.join(_escape_latex_text(i) for i in items)}}}"
    return {"plain": plain_txt, "html": html_txt, "latex": latex_txt}


def _find_target_journal(
    project: dict[str, Any],
    *,
    domain_packs_dir: Path,
    data_dir: Path,
) -> dict[str, Any] | None:
    target_jid = str(project.get("target_journal_id") or "").strip()
    if not target_jid:
        return None
    journals = load_journals(
        domain_packs_dir,
        domain_pack="all",
        custom_journals_dir=data_dir / "custom_journals",
    )
    return next((j for j in journals if str(j.get("id") or "") == target_jid), None)


def _extract_cff_field(project_root: Path, key: str) -> Any:
    for rel in ("CITATION.cff", "manuscript/CITATION.cff", "submission/CITATION.cff"):
        p = project_root / rel
        if not _is_safe_project_file(p, project_root):
            continue
        try:
            data = yaml.safe_load(_read_text_safe(p))
        except Exception:
            continue
        if isinstance(data, dict) and data.get(key):
            return data.get(key)
    return None


def extract_portal_kit(
    project: dict[str, Any],
    *,
    domain_packs_dir: Path,
    data_dir: Path,
) -> dict[str, Any]:
    """Deterministically extract clean, portal-ready submission metadata fields."""
    project_root = Path(str(project["root_path"]))
    target_journal = _find_target_journal(
        project,
        domain_packs_dir=domain_packs_dir,
        data_dir=data_dir,
    )
    abstract_limit: int | None = None
    if target_journal is not None:
        raw_lim = target_journal.get("abstract_max_words")
        if raw_lim is None and isinstance(target_journal.get("limits"), dict):
            raw_lim = target_journal["limits"].get("abstract_words")
        if isinstance(raw_lim, (int, float)) and not isinstance(raw_lim, bool) and int(raw_lim) > 0:
            abstract_limit = int(raw_lim)

    ms_files = _discover_manuscript_files(project_root)
    primary_rel = ms_files[0][0].relative_to(project_root).as_posix() if ms_files else None

    title_raw = ""
    title_kind: SourceKind = "plain"
    running_raw = ""
    running_kind: SourceKind = "plain"
    abstract_raw = ""
    abstract_kind: SourceKind = "plain"
    keywords_list: list[str] = []
    authors_list: list[dict[str, Any]] = []
    declarations_map: dict[str, tuple[str, SourceKind, str]] = {}

    for path, kind in ms_files:
        raw = _read_text_safe(path)
        if not raw.strip():
            continue
        rel = path.relative_to(project_root).as_posix()
        meta, body = _parse_frontmatter(raw) if kind == "markdown" else ({}, raw)
        tex_clean = _strip_latex_comments(raw) if kind == "latex" else ""

        # Title & running title
        if not title_raw:
            if kind == "latex":
                opt_t, full_t = _extract_balanced_command(tex_clean, "title")
                if full_t:
                    title_raw = full_t
                    title_kind = "latex"
                if opt_t and not running_raw:
                    running_raw = opt_t
                    running_kind = "latex"
            else:
                if meta.get("title"):
                    title_raw = str(meta["title"]).strip()
                    title_kind = "plain"
                else:
                    hm = re.search(r"(?m)^#\s+(.+?)\s*$", body)
                    if hm:
                        title_raw = hm.group(1).strip()
                        title_kind = "markdown"

        if not running_raw:
            if kind == "latex":
                for cmd in ("shorttitle", "titlerunning"):
                    _, val = _extract_balanced_command(tex_clean, cmd)
                    if val:
                        running_raw = val
                        running_kind = "latex"
                        break
            elif meta.get("short_title") or meta.get("running_title"):
                running_raw = str(meta.get("short_title") or meta.get("running_title")).strip()
                running_kind = "plain"

        # Authors
        if not authors_list:
            if kind == "latex":
                authors_list = _extract_authors_from_latex(tex_clean)
            elif meta.get("authors"):
                authors_list = _extract_authors_from_yaml(meta.get("authors"))

        # Abstract
        if not abstract_raw:
            if kind == "latex":
                am = _LATEX_ENV_ABSTRACT_RE.search(tex_clean)
                if am:
                    abstract_raw = am.group(1).strip()
                    abstract_kind = "latex"
            else:
                for heading, content in _extract_markdown_sections(body):
                    if heading.lower().strip() == "abstract":
                        abstract_raw = content
                        abstract_kind = "markdown"
                        break

        # Keywords
        if not keywords_list:
            if kind == "latex":
                _, kw_val = _extract_balanced_command(tex_clean, "keywords")
                if not kw_val:
                    km = _LATEX_ENV_KEYWORDS_RE.search(tex_clean)
                    kw_val = km.group(1).strip() if km else None
                if kw_val:
                    keywords_list = _parse_keywords_list(kw_val, "latex")
            else:
                if meta.get("keywords"):
                    keywords_list = _parse_keywords_list(meta.get("keywords"), "plain")
                else:
                    km = re.search(r"(?im)^(?:\*\*|__)?(?:keywords?|index\s+terms?)(?:\*\*|__)?\s*:\s*(.+)$", body)
                    if km:
                        keywords_list = _parse_keywords_list(km.group(1), "markdown")

        # Declarations (first matching spec wins so AI-Use Disclosure never fills Competing Interests)
        sections = _extract_latex_sections(raw) if kind == "latex" else _extract_markdown_sections(body)
        for heading, content in sections:
            for dkey, _dlabel, dpat in _DECLARATION_SPECS:
                if dpat.search(heading):
                    if dkey not in declarations_map:
                        declarations_map[dkey] = (content, kind, rel)
                    break

    # Check dedicated submission/declarations.md as well
    decl_file = project_root / "submission" / "declarations.md"
    if _is_safe_project_file(decl_file, project_root):
        d_raw = _read_text_safe(decl_file)
        for heading, content in _extract_markdown_sections(d_raw):
            for dkey, _dlabel, dpat in _DECLARATION_SPECS:
                if dpat.search(heading):
                    if dkey not in declarations_map:
                        declarations_map[dkey] = (content, "markdown", "submission/declarations.md")
                    break

    # Fallbacks from CITATION.cff and project metadata
    if not authors_list:
        authors_list = _extract_authors_from_cff(project_root)
    if not keywords_list:
        cff_kw = _extract_cff_field(project_root, "keywords")
        if cff_kw:
            keywords_list = _parse_keywords_list(cff_kw, "plain")
    if not title_raw:
        cff_title = _extract_cff_field(project_root, "title")
        title_raw = str(cff_title).strip() if cff_title else str(project.get("name") or "").strip()
        title_kind = "plain"

    # Cover letter discovery
    cover_raw = ""
    cover_kind: SourceKind = "markdown"
    cover_source: str | None = None
    for rel in (
        "submission/cover_letter.md",
        "submission/cover_letter.txt",
        "manuscript/cover_letter.md",
        "manuscript/cover_letter.txt",
        "manuscript/cover_letter.tex",
    ):
        cp = project_root / rel
        if _is_safe_project_file(cp, project_root):
            txt = _read_text_safe(cp)
            if txt.strip():
                cover_raw = txt
                cover_source = rel
                cover_kind = "latex" if cp.suffix.lower() == ".tex" else ("plain" if cp.suffix.lower() == ".txt" else "markdown")
                break

    title_fmt = build_field_formats(title_raw, source_kind=title_kind)
    running_fmt = build_field_formats(running_raw, source_kind=running_kind)
    authors_fmt = _format_authors_block(authors_list)
    abstract_fmt = build_field_formats(abstract_raw, source_kind=abstract_kind)
    keywords_fmt = _format_keywords_block(keywords_list)
    cover_fmt = build_field_formats(cover_raw, source_kind=cover_kind)

    abs_words = count_abstract_words(abstract_raw) if abstract_raw else 0
    within_limit: bool | None = (abs_words <= abstract_limit) if (abstract_limit is not None and abs_words > 0) else None

    declarations_out: list[dict[str, Any]] = []
    found_decls = 0
    for dkey, dlabel, _dpat in _DECLARATION_SPECS:
        entry = declarations_map.get(dkey)
        if entry is not None:
            content, kind, src_rel = entry
            fmt = build_field_formats(content, source_kind=kind)
            found = bool(fmt["plain"])
            if found:
                found_decls += 1
            declarations_out.append(
                {
                    "key": dkey,
                    "label": dlabel,
                    "found": found,
                    "source": src_rel,
                    **fmt,
                }
            )
        else:
            declarations_out.append(
                {
                    "key": dkey,
                    "label": dlabel,
                    "found": False,
                    "source": None,
                    "plain": "",
                    "html": "",
                    "latex": "",
                }
            )

    fields_out: dict[str, Any] = {
        "title": {
            "found": bool(title_fmt["plain"]),
            "char_count": len(title_fmt["plain"]),
            **title_fmt,
        },
        "running_title": {
            "found": bool(running_fmt["plain"]),
            "char_count": len(running_fmt["plain"]),
            "recommended_max_chars": 50,
            **running_fmt,
        },
        "authors": {
            "found": len(authors_list) > 0,
            "count": len(authors_list),
            "authors_list": authors_list,
            **authors_fmt,
        },
        "abstract": {
            "found": bool(abstract_fmt["plain"]),
            "word_count": abs_words,
            "word_limit": abstract_limit,
            "within_limit": within_limit,
            **abstract_fmt,
        },
        "keywords": {
            "found": len(keywords_list) > 0,
            "count": len(keywords_list),
            "items": keywords_list,
            **keywords_fmt,
        },
        "cover_letter": {
            "found": bool(cover_fmt["plain"]),
            "source": cover_source,
            "word_count": count_abstract_words(cover_raw) if cover_raw else 0,
            **cover_fmt,
        },
    }

    populated_count = sum(1 for v in fields_out.values() if v.get("found")) + found_decls
    total_fields_count = len(fields_out) + len(declarations_out)

    return {
        "project_slug": str(project.get("slug") or ""),
        "target_journal": (
            {
                "id": str(target_journal.get("id") or ""),
                "name": str(target_journal.get("name") or ""),
                "short_name": str(target_journal.get("short_name") or target_journal.get("name") or ""),
                "abstract_max_words": abstract_limit,
            }
            if target_journal
            else None
        ),
        "manuscript_source": primary_rel,
        "fields": fields_out,
        "declarations": declarations_out,
        "populated_count": populated_count,
        "total_fields_count": total_fields_count,
    }
