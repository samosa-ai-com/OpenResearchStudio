"""Deterministic PHI / PII column, filename, biomedical header, and text leak scanner."""

from __future__ import annotations

import csv
import hashlib
import re
import shutil
import subprocess
import uuid
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

# Token-bounded both left and right so biomedical terms like `mrna`, `dobutamine`,
# `phoneme`, `mobile_imu`, `phone_accel` NEVER trigger false positives.
PHI_COLUMN_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("mrn", re.compile(r"(?<![a-z0-9])(mrn|medical[_-]?record(?:[_-]?num(?:ber)?)?|chart[_-]?num(?:ber)?)(?![a-z0-9])", re.I), "high"),
    ("ssn", re.compile(r"(?<![a-z0-9])(ssn|social[_-]?sec(?:urity)?(?:[_-]?num(?:ber)?)?)(?![a-z0-9])", re.I), "high"),
    ("dob", re.compile(r"(?<![a-z0-9])(dob|date[_-]?of[_-]?birth|birth[_-]?date|birthdate)(?![a-z0-9])", re.I), "high"),
    ("patient_name", re.compile(r"(?<![a-z0-9])(patient[_-]?name|first[_-]?name|last[_-]?name|full[_-]?name|surname|given[_-]?name)(?![a-z0-9])", re.I), "high"),
    ("contact_info", re.compile(r"(?<![a-z0-9])(phone(?:[_-]?num(?:ber)?|[_-]?id|[_-]?no)?|telephone|fax|email|e[_-]?mail)(?![a-z0-9])", re.I), "medium"),
    ("mobile_contact", re.compile(r"(?<![a-z0-9])mobile(?:[_-]?num(?:ber)?|[_-]?phone)(?![a-z0-9])", re.I), "medium"),
    ("address", re.compile(r"(?<![a-z0-9])(street(?:[_-]?address)?|home[_-]?address|mailing[_-]?address|zip[_-]?code|postal[_-]?code)(?![a-z0-9])", re.I), "medium"),
    ("account_or_ip", re.compile(r"(?<![a-z0-9])(account[_-]?num(?:ber)?|license[_-]?num(?:ber)?|ip[_-]?address|device[_-]?serial)(?![a-z0-9])", re.I), "medium"),
)

PHI_TEXT_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("ssn", re.compile(r"\b\d{3}-\d{2}-\d{4}\b"), "high"),
    ("mrn", re.compile(r"\bMRN\s*[:#]?\s*\d{6,10}\b", re.I), "high"),
    ("dob", re.compile(r"\bDOB\s*[:#]?\s*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b", re.I), "high"),
    ("phone", re.compile(r"\b(?:\+1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b"), "medium"),
    ("email", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "medium"),
)

SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("openai_key", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("github_pat", re.compile(r"\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b")),
    ("aws_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("pem_private_key", re.compile(r"-----BEGIN (?:RSA |EC |ED25519 |OPENSSH )?PRIVATE KEY-----")),
)

WORKSTATION_PATH_RE = re.compile(r"(?:/home/[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/|C:\\Users\\[A-Za-z0-9._-]+\\)")

_TEXT_SUFFIXES = frozenset({".md", ".tex", ".txt", ".json", ".jsonld", ".yaml", ".yml", ".cff", ".py", ".bib", ".html", ".xml", ".rst"})


def _tag_local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def compute_finding_hash(*parts: Any) -> str:
    payload = "|".join(str(p or "").strip().lower() for p in parts)
    return hashlib.sha256(payload.encode("utf-8", errors="ignore")).hexdigest()[:16]


def _file_content_token(fp: Path) -> str:
    """Identify a file by its bytes so a dismissal never carries over to different content."""
    try:
        with fp.open("rb") as handle:
            return hashlib.file_digest(handle, "sha256").hexdigest()
    except OSError:
        return f"unreadable-{uuid.uuid4().hex}"


def scrub_phi_text(text: str) -> str:
    """Redact common direct PHI text patterns for diagnostic logs."""
    out = text
    for label, pattern, _sev in PHI_TEXT_PATTERNS:
        if label in {"ssn", "mrn", "dob", "phone"}:
            out = pattern.sub(f"[REDACTED_{label.upper()}]", out)
    return out


def scan_text(
    text: str,
    *,
    allow_emails: bool = False,
    file_label: str = "",
    check_secrets_and_paths: bool = False,
) -> list[dict[str, Any]]:
    """Scan text for common PHI/PII identifier patterns (and optional secrets/host paths)."""
    findings: list[dict[str, Any]] = []
    for label, pattern, severity in PHI_TEXT_PATTERNS:
        if allow_emails and label == "email":
            continue
        for match in pattern.finditer(text):
            excerpt = match.group(0)[:4] + "***REDACTED***"
            fhash = compute_finding_hash(f"text_{label}", file_label, match.group(0))
            findings.append(
                {
                    "kind": f"text_{label}",
                    "severity": severity,
                    "excerpt": excerpt,
                    "offset": match.start(),
                    "detail": f"Matched {label.upper()} pattern in text ({excerpt}).",
                    "finding_hash": fhash,
                    "category": "direct_phi" if severity == "high" else "contextual_pii",
                }
            )
    if check_secrets_and_paths:
        for label, pattern in SECRET_PATTERNS:
            for match in pattern.finditer(text):
                findings.append(
                    {
                        "kind": f"secret_{label}",
                        "severity": "high",
                        "excerpt": match.group(0)[:6] + "***REDACTED***",
                        "offset": match.start(),
                        "detail": f"Potential unregistered secret ({label}) detected.",
                        "finding_hash": compute_finding_hash(f"secret_{label}", file_label, match.start()),
                        "category": "secret",
                    }
                )
        for match in WORKSTATION_PATH_RE.finditer(text):
            findings.append(
                {
                    "kind": "host_path_leak",
                    "severity": "medium",
                    "excerpt": match.group(0),
                    "offset": match.start(),
                    "detail": f"Absolute workstation path leaked: {match.group(0)}",
                    "finding_hash": compute_finding_hash("host_path_leak", file_label, match.group(0)),
                    "category": "path_leak",
                }
            )
    return findings


def scan_columns(
    columns: list[str],
    *,
    ignored_columns: set[str] | None = None,
    file_label: str = "",
) -> list[dict[str, Any]]:
    """Check tabular column headers for identifiable PHI names."""
    ignored_l = {c.strip().lower() for c in (ignored_columns or set())}
    findings: list[dict[str, Any]] = []
    for col in columns:
        cleaned = col.strip()
        if not cleaned or cleaned.lower() in ignored_l:
            continue
        if re.search(r"(?:accel|gyro|imu|sensor|mag)", cleaned, re.I):
            continue
        for label, pattern, severity in PHI_COLUMN_PATTERNS:
            if pattern.search(cleaned):
                fhash = compute_finding_hash("phi_column", file_label, cleaned, label)
                findings.append(
                    {
                        "kind": "phi_column",
                        "severity": severity,
                        "column": cleaned,
                        "label": label,
                        "category": "direct_phi" if severity == "high" else "contextual_pii",
                        "detail": f"Column {cleaned!r} matches {label} identifier pattern.",
                        "finding_hash": fhash,
                    }
                )
                break
    return findings


def _scan_edf_header(fp: Path) -> list[dict[str, Any]]:
    """Inspect EDF/BDF fixed 256-byte ASCII header (bytes 8:88 patient ID, 88:168 recording ID)."""
    findings: list[dict[str, Any]] = []
    try:
        with fp.open("rb") as fh:
            hdr = fh.read(256)
        if len(hdr) < 168:
            return findings
        patient_id = hdr[8:88].decode("ascii", errors="ignore").strip()
        recording_id = hdr[88:168].decode("ascii", errors="ignore").strip()
        anon_tokens = {"", "x", "x x x x", "anonymous", "deidentified", "sub-"}
        # Standard EDF+ anonymized starts with "X X X X" or "sub-"; warn if real text/DOB/name appears.
        p_norm = re.sub(r"\s+", " ", patient_id.lower()).strip()
        if p_norm and p_norm not in anon_tokens and not p_norm.startswith(("x x x", "sub-", "anon")):
            if re.search(r"[a-z]{2,}\s+[a-z]{2,}", patient_id, re.I) or re.search(r"\d{2}-[a-z]{3}-\d{4}", patient_id, re.I):
                findings.append(
                    {
                        "kind": "edf_patient_header",
                        "severity": "high",
                        "file": fp.name,
                        "category": "direct_phi",
                        "detail": "EDF/BDF patient header appears non-anonymous (may contain name or DOB).",
                        "finding_hash": compute_finding_hash("edf_patient_header", fp.name, "patient"),
                    }
                )
        for hit in scan_text(f"{patient_id}\n{recording_id}", file_label=fp.name):
            findings.append({**hit, "file": fp.name})
    except Exception:
        pass
    return findings


def _scan_dicom_header(fp: Path) -> list[dict[str, Any]]:
    """Lightweight stdlib DICOM preamble + Group 0010 patient tag scanner."""
    findings: list[dict[str, Any]] = []
    try:
        with fp.open("rb") as fh:
            raw = fh.read(65536)
        if len(raw) < 132 or raw[128:132] != b"DICM":
            return findings
        # Search little-endian explicit/implicit Group 0010 tags: (0010,0010), (0010,0020), (0010,0030)
        tag_specs = (
            (b"\x10\x00\x10\x00", "PatientName"),
            (b"\x10\x00\x20\x00", "PatientID"),
            (b"\x10\x00\x30\x00", "PatientBirthDate"),
        )
        for sig, tag_name in tag_specs:
            idx = raw.find(sig, 132)
            if idx == -1 or idx + 8 > len(raw):
                continue
            vr = raw[idx + 4 : idx + 6]
            if vr in {b"PN", b"LO", b"DA", b"SH"}:
                length = int.from_bytes(raw[idx + 6 : idx + 8], "little")
                val_bytes = raw[idx + 8 : idx + 8 + min(length, 128)]
            else:
                length = int.from_bytes(raw[idx + 4 : idx + 8], "little")
                val_bytes = raw[idx + 8 : idx + 8 + min(length, 128)]
            val = val_bytes.decode("latin-1", errors="ignore").strip("\x00 ").strip()
            if val and val.lower() not in {"anonymous", "anon", "deidentified", "unknown", "x"} and not val.lower().startswith("sub-"):
                findings.append(
                    {
                        "kind": f"dicom_{tag_name.lower()}",
                        "severity": "high",
                        "file": fp.name,
                        "category": "direct_phi",
                        "detail": f"DICOM tag {tag_name} is populated (non-anonymous).",
                        "finding_hash": compute_finding_hash("dicom", fp.name, tag_name),
                    }
                )
    except Exception:
        pass
    return findings


def _scan_xlsx_file(fp: Path, *, ignored_columns: set[str] | None = None) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    try:
        with zipfile.ZipFile(fp, "r") as zf:
            names = set(zf.namelist())
            shared: list[str] = []
            if "xl/sharedStrings.xml" in names:
                xml_bytes = zf.read("xl/sharedStrings.xml")[:1_000_000]
                root = ET.fromstring(xml_bytes)
                for si in root.iter():
                    if _tag_local(si.tag) == "t" and si.text:
                        shared.append(si.text)
                if shared:
                    for hit in scan_text("\n".join(shared[:2000]), file_label=fp.name):
                        findings.append({**hit, "file": fp.name})
            sheet_names = sorted(n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
            if sheet_names:
                sxml = zf.read(sheet_names[0])[:500_000]
                sroot = ET.fromstring(sxml)
                header_cells: list[str] = []
                for row in sroot.iter():
                    if _tag_local(row.tag) == "row" and row.attrib.get("r") == "1":
                        for c in row:
                            ctype = c.attrib.get("t", "")
                            for child in c.iter():
                                if _tag_local(child.tag) == "v" and child.text is not None:
                                    if ctype == "s":
                                        idx = int(child.text)
                                        if 0 <= idx < len(shared):
                                            header_cells.append(shared[idx])
                                    else:
                                        header_cells.append(child.text)
                                elif _tag_local(child.tag) == "t" and child.text:
                                    header_cells.append(child.text)
                        break
                for hit in scan_columns(header_cells, ignored_columns=ignored_columns, file_label=fp.name):
                    findings.append({**hit, "file": fp.name})
    except Exception:
        pass
    return findings


def _scan_docx_file(fp: Path, *, allow_author_emails: bool = True, check_secrets_and_paths: bool = False) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    try:
        with zipfile.ZipFile(fp, "r") as zf:
            if "word/document.xml" not in zf.namelist():
                return findings
            root = ET.fromstring(zf.read("word/document.xml")[:2_000_000])
            text = " ".join(el.text for el in root.iter() if _tag_local(el.tag) == "t" and el.text)
            allow_emails = allow_author_emails and ("correspond" in text.lower() or "author" in text.lower())
            for hit in scan_text(text, allow_emails=allow_emails, file_label=fp.name, check_secrets_and_paths=check_secrets_and_paths):
                findings.append({**hit, "file": fp.name})
    except Exception:
        pass
    return findings


def _scan_pdf_file(
    fp: Path,
    *,
    allow_author_emails: bool = True,
    check_secrets_and_paths: bool = False,
) -> tuple[list[dict[str, Any]], str | None]:
    """Scan up to the first 10 pages of a PDF via ``pdftotext``.

    Returns ``(findings, unscanned_reason)``; when ``unscanned_reason`` is not
    ``None``, the PDF was NOT successfully read and callers must NOT treat it as clean.
    """
    if not shutil.which("pdftotext"):
        return [], "pdftotext_not_installed"
    findings: list[dict[str, Any]] = []
    try:
        proc = subprocess.run(
            ["pdftotext", "-l", "10", str(fp), "-"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return [], "pdftotext_timeout"
    except Exception as exc:
        return [], f"pdftotext_error_{type(exc).__name__}"

    if proc.returncode != 0:
        return [], f"pdftotext_failed_rc_{proc.returncode}"

    if proc.stdout:
        text = proc.stdout[:200_000]
        allow_emails = allow_author_emails and ("correspond" in text.lower() or "author" in text.lower() or "@" in text[:2500])
        for hit in scan_text(text, allow_emails=allow_emails, file_label=fp.name, check_secrets_and_paths=check_secrets_and_paths):
            findings.append({**hit, "file": fp.name})
    return findings, None


def _is_author_email_allowed(fp: Path, raw: str, allow_author_emails: bool) -> bool:
    if not allow_author_emails:
        return False
    name_l = fp.name.lower()
    if name_l in {"citation.cff", "dataset_description.json", "cover_letter.md", "cover_letter.txt"}:
        return True
    suffix = fp.suffix.lower()
    if suffix in {".tex", ".md", ".cff", ".rst"}:
        head_l = raw[:4000].lower()
        return any(tok in head_l for tok in ("correspond", "\\author", "authors:", "affiliation", "orcid", "dear editor"))
    return False


def scan_path(
    target: Path,
    *,
    max_files: int | None = 500,
    max_text_bytes: int = 200_000,
    allow_author_emails: bool = True,
    ignored_columns: set[str] | None = None,
    dismissed_hashes: set[str] | None = None,
    check_secrets_and_paths: bool = False,
) -> dict[str, Any]:
    """Scan filenames, CSV/TSV/XLSX headers, EDF/DICOM headers, DOCX/PDF, and text files for PHI/PII."""
    raw_findings: list[dict[str, Any]] = []
    unscanned_files: list[dict[str, str]] = []
    files_scanned = 0
    truncated_scan = False
    if not target.exists():
        return {
            "auditor": "phi_scanner",
            "passed": True,
            "files_scanned": 0,
            "unscanned_count": 0,
            "unscanned_files": [],
            "truncated_scan": False,
            "high_severity_count": 0,
            "dismissed_count": 0,
            "findings": [],
        }

    targets = [target] if target.is_file() else sorted(p for p in target.rglob("*") if p.is_file())
    if max_files is not None and len(targets) > max_files:
        truncated_scan = True
        targets = targets[:max_files]

    for fp in targets:
        rel_label = fp.name if target.is_file() else fp.relative_to(target).as_posix()
        name_hits = scan_columns([fp.stem], ignored_columns=ignored_columns, file_label=rel_label)
        for hit in name_hits:
            raw_findings.append({**hit, "file": rel_label, "kind": "phi_filename"})
        suffix = fp.suffix.lower()
        if suffix == ".pdf":
            pdf_hits, unscanned_reason = _scan_pdf_file(
                fp,
                allow_author_emails=allow_author_emails,
                check_secrets_and_paths=check_secrets_and_paths,
            )
            if unscanned_reason is not None:
                unscanned_files.append({"file": rel_label, "reason": unscanned_reason})
                raw_findings.append(
                    {
                        "kind": "phi_pdf_unscanned",
                        "severity": "high",
                        "file": rel_label,
                        "detail": (
                            f"PDF could not be scanned for PHI ({unscanned_reason}); "
                            "install pdftotext (poppler-utils) or review manually."
                        ),
                        "finding_hash": compute_finding_hash(
                            "phi_pdf_unscanned", rel_label, unscanned_reason, _file_content_token(fp)
                        ),
                        "category": "unscanned_file",
                    }
                )
            else:
                files_scanned += 1
                raw_findings.extend({**hit, "file": rel_label} for hit in pdf_hits)
            continue

        files_scanned += 1
        if suffix in {".csv", ".tsv"}:
            try:
                delim = "\t" if suffix == ".tsv" else ","
                with fp.open("r", encoding="utf-8", errors="ignore") as handle:
                    reader = csv.reader(handle, delimiter=delim)
                    header = next(reader, [])
                    for hit in scan_columns(header, ignored_columns=ignored_columns, file_label=rel_label):
                        raw_findings.append({**hit, "file": rel_label})
                    # Stratified sample: first 50 rows + tail 50 rows
                    head_rows: list[str] = []
                    from collections import deque

                    tail_rows: deque[str] = deque(maxlen=50)
                    for idx, row in enumerate(reader):
                        joined = " ".join(row)
                        if idx < 50:
                            head_rows.append(joined)
                        else:
                            tail_rows.append(joined)
                        if idx >= 5000:
                            truncated_scan = True
                            break
                    sample_text = "\n".join(head_rows + list(tail_rows))
                    if sample_text:
                        for hit in scan_text(sample_text, file_label=rel_label, check_secrets_and_paths=check_secrets_and_paths):
                            raw_findings.append({**hit, "file": rel_label})
            except Exception:
                continue
        elif suffix in {".edf", ".bdf"}:
            for hit in _scan_edf_header(fp):
                raw_findings.append({**hit, "file": rel_label})
        elif suffix in {".dcm", ".dicom"}:
            for hit in _scan_dicom_header(fp):
                raw_findings.append({**hit, "file": rel_label})
        elif suffix == ".xlsx":
            for hit in _scan_xlsx_file(fp, ignored_columns=ignored_columns):
                raw_findings.append({**hit, "file": rel_label})
        elif suffix == ".docx":
            for hit in _scan_docx_file(fp, allow_author_emails=allow_author_emails, check_secrets_and_paths=check_secrets_and_paths):
                raw_findings.append({**hit, "file": rel_label})
        elif suffix in _TEXT_SUFFIXES:
            try:
                raw_bytes = fp.read_bytes()
                if max_text_bytes is not None and len(raw_bytes) > max_text_bytes:
                    raw = raw_bytes[:max_text_bytes].decode("utf-8", errors="ignore")
                    truncated_scan = True
                else:
                    raw = raw_bytes.decode("utf-8", errors="ignore")
                allow_emails = _is_author_email_allowed(fp, raw, allow_author_emails)
                for hit in scan_text(
                    raw,
                    allow_emails=allow_emails,
                    file_label=rel_label,
                    check_secrets_and_paths=check_secrets_and_paths,
                ):
                    raw_findings.append({**hit, "file": rel_label})
            except Exception:
                continue

    dismissed = dismissed_hashes or set()
    active_findings: list[dict[str, Any]] = []
    dismissed_count = 0
    for f in raw_findings:
        if f.get("finding_hash") in dismissed:
            dismissed_count += 1
        else:
            active_findings.append(f)

    high_count = sum(1 for f in active_findings if f.get("severity") == "high")
    return {
        "auditor": "phi_scanner",
        "passed": high_count == 0,
        "files_scanned": files_scanned,
        "unscanned_count": len(unscanned_files),
        "unscanned_files": unscanned_files,
        "truncated_scan": truncated_scan,
        "high_severity_count": high_count,
        "dismissed_count": dismissed_count,
        "findings": active_findings,
    }
