"""Deterministic PHI / PII column, filename, biomedical header, and text leak scanner."""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import re
import shutil
import subprocess
import uuid
import xml.etree.ElementTree as ET
import zipfile
from collections import deque
from pathlib import Path
from typing import Any

# Token-bounded both left and right so biomedical terms like `mrna`, `dobutamine`,
# `phoneme`, `mobile_imu`, `phone_accel` NEVER trigger false positives.
PHI_COLUMN_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    (
        "mrn",
        re.compile(
            r"(?<![a-z0-9])(mrn|medical[_-]?record(?:[_-]?num(?:ber)?)?|chart[_-]?num(?:ber)?)(?![a-z0-9])",
            re.I,
        ),
        "high",
    ),
    (
        "ssn",
        re.compile(
            r"(?<![a-z0-9])(ssn|social[_-]?sec(?:urity)?(?:[_-]?num(?:ber)?)?)(?![a-z0-9])",
            re.I,
        ),
        "high",
    ),
    (
        "dob",
        re.compile(
            r"(?<![a-z0-9])(dob|date[_-]?of[_-]?birth|birth[_-]?date|birthdate)(?![a-z0-9])",
            re.I,
        ),
        "high",
    ),
    (
        "patient_name",
        re.compile(
            r"(?<![a-z0-9])("
            r"patient[_-]?name|first[_-]?name|last[_-]?name|full[_-]?name|middle[_-]?name|"
            r"maiden[_-]?name|guardian[_-]?name|mother[_-]?name|father[_-]?name|"
            r"surname|given[_-]?name"
            r")(?![a-z0-9])",
            re.I,
        ),
        "high",
    ),
    (
        "health_plan_id",
        re.compile(
            r"(?<![a-z0-9])("
            r"health[_-]?plan(?:[_-]?id|[_-]?num(?:ber)?)?|"
            r"beneficiary[_-]?id|"
            r"medicare(?:[_-]?id|[_-]?num(?:ber)?)?|"
            r"medicaid(?:[_-]?id|[_-]?num(?:ber)?)?|"
            r"insurance[_-]?(?:id|num(?:ber)?)|"
            r"member[_-]?id"
            r")(?![a-z0-9])",
            re.I,
        ),
        "high",
    ),
    (
        "clinical_date",
        re.compile(
            r"(?<![a-z0-9])("
            r"admit[_-]?date|admission[_-]?date|discharge[_-]?date|visit[_-]?date|"
            r"exam[_-]?date|surgery[_-]?date|procedure[_-]?date|"
            r"date[_-]?of[_-]?death|death[_-]?date|dod"
            r")(?![a-z0-9])",
            re.I,
        ),
        "medium",
    ),
    (
        "contact_info",
        re.compile(
            r"(?<![a-z0-9])(phone(?:[_-]?num(?:ber)?|[_-]?id|[_-]?no)?|telephone|fax|email|e[_-]?mail)(?![a-z0-9])",
            re.I,
        ),
        "medium",
    ),
    (
        "mobile_contact",
        re.compile(r"(?<![a-z0-9])mobile(?:[_-]?num(?:ber)?|[_-]?phone)(?![a-z0-9])", re.I),
        "medium",
    ),
    (
        "address",
        re.compile(
            r"(?<![a-z0-9])(street(?:[_-]?address)?|home[_-]?address|mailing[_-]?address|zip[_-]?code|postal[_-]?code)(?![a-z0-9])",
            re.I,
        ),
        "medium",
    ),
    (
        "account_or_ip",
        re.compile(
            r"(?<![a-z0-9])(account[_-]?num(?:ber)?|license[_-]?num(?:ber)?|ip[_-]?address|device[_-]?serial)(?![a-z0-9])",
            re.I,
        ),
        "medium",
    ),
)

# SSA-validated SSN pattern excludes impossible area (000, 666, 900-999), group (00), and serial (0000).
PHI_TEXT_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("ssn", re.compile(r"\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b"), "high"),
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

WORKSTATION_PATH_RE = re.compile(
    r"(?:/home/[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/|C:\\Users\\[A-Za-z0-9._-]+\\)"
)

_AGE_COLUMN_RE = re.compile(
    r"(?<![a-z0-9])(age|age[_-]?years|age[_-]?yrs|patient[_-]?age)(?![a-z0-9])",
    re.I,
)
_EXACT_DATE_RE = re.compile(r"^(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4})$")
_ANON_HEADER_TOKENS = frozenset({"", "x", "x x x x", "anonymous", "anon", "deidentified", "unknown", "sub-"})

_TEXT_SUFFIXES = frozenset(
    {".md", ".tex", ".txt", ".jsonld", ".yaml", ".yml", ".cff", ".py", ".bib", ".html", ".xml", ".rst"}
)
_JSON_SUFFIXES = frozenset({".json", ".jsonl"})
_BINARY_CONTAINER_SUFFIXES = frozenset({".h5", ".hdf5", ".mat"})

_XLSX_MAX_SHARED_STRINGS = 20_000
_XLSX_MAX_SHARED_XML_BYTES = 4_000_000
_XLSX_MAX_SHEET_XML_BYTES = 2_000_000
_CSV_MAX_ROWS_SCANNED = 50_000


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
                        "finding_hash": compute_finding_hash(
                            f"secret_{label}", file_label, match.start()
                        ),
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
                    "finding_hash": compute_finding_hash(
                        "host_path_leak", file_label, match.group(0)
                    ),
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
    seen: set[tuple[str, str]] = set()
    for col in columns:
        cleaned = col.strip()
        if not cleaned or cleaned.lower() in ignored_l:
            continue
        if re.search(r"(?<![a-z0-9])(?:accel|gyro|imu|sensor|mag(?:netometer)?)(?![a-z0-9])", cleaned, re.I):
            continue
        for label, pattern, severity in PHI_COLUMN_PATTERNS:
            if pattern.search(cleaned):
                dedup_key = (cleaned.lower(), label)
                if dedup_key in seen:
                    break
                seen.add(dedup_key)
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


def _scan_tabular_csv(
    fp: Path,
    *,
    delim: str,
    ignored_columns: set[str] | None,
    file_label: str,
    check_secrets_and_paths: bool,
) -> tuple[list[dict[str, Any]], bool, str | None]:
    """Scan CSV/TSV headers and per-column sampled cell values for PHI, Age > 89, and exact dates."""
    findings: list[dict[str, Any]] = []
    truncated = False
    ignored_l = {c.strip().lower() for c in (ignored_columns or set())}

    try:
        with fp.open("r", encoding="utf-8", errors="ignore") as handle:
            reader = csv.reader(handle, delimiter=delim)
            header = next(reader, [])
            header_hits = scan_columns(header, ignored_columns=ignored_columns, file_label=file_label)
            findings.extend({**hit, "file": file_label} for hit in header_hits)
            date_flagged_cols = {
                str(hit.get("column") or "").strip().lower()
                for hit in header_hits
                if hit.get("label") in {"dob", "clinical_date"}
            }

            sampled_rows: list[list[str]] = []
            tail_rows: deque[list[str]] = deque(maxlen=50)
            for idx, row in enumerate(reader):
                if idx < 100 or idx % 50 == 0:
                    sampled_rows.append(row)
                else:
                    tail_rows.append(row)
                if idx >= _CSV_MAX_ROWS_SCANNED:
                    truncated = True
                    break
            sampled_rows.extend(tail_rows)
    except Exception as exc:
        return [], False, f"csv_read_error_{type(exc).__name__}"

    if not sampled_rows:
        return findings, truncated, None

    # Deduplicate value hits per (kind, column) while counting occurrences
    col_value_hits: dict[tuple[str, str], dict[str, Any]] = {}
    age_over_89_counts: dict[str, int] = {}
    exact_date_counts: dict[str, int] = {}

    for row in sampled_rows:
        for col_idx, cell in enumerate(row):
            val = cell.strip()
            if not val:
                continue
            col_name = header[col_idx].strip() if col_idx < len(header) and header[col_idx].strip() else f"col_{col_idx}"
            col_l = col_name.lower()
            if col_l in ignored_l:
                continue

            # HIPAA Safe Harbor: Age > 89
            if _AGE_COLUMN_RE.search(col_name):
                try:
                    num = float(val)
                except ValueError:
                    num = -1.0
                if 89 < num <= 130:
                    age_over_89_counts[col_name] = age_over_89_counts.get(col_name, 0) + 1

            # Exact calendar dates (unless column already flagged as dob/clinical_date)
            if col_l not in date_flagged_cols and _EXACT_DATE_RE.match(val):
                exact_date_counts[col_name] = exact_date_counts.get(col_name, 0) + 1

            # Direct PHI/PII text pattern checks attributed to the column
            cell_hits = scan_text(
                val,
                file_label=file_label,
                check_secrets_and_paths=check_secrets_and_paths,
            )
            for hit in cell_hits:
                key = (str(hit["kind"]), col_name)
                if key not in col_value_hits:
                    fhash = compute_finding_hash(hit["kind"], file_label, col_name)
                    col_value_hits[key] = {
                        **hit,
                        "file": file_label,
                        "column": col_name,
                        "match_count": 1,
                        "finding_hash": fhash,
                    }
                else:
                    col_value_hits[key]["match_count"] += 1

    for entry in col_value_hits.values():
        count = entry["match_count"]
        label = entry["kind"].replace("text_", "").upper()
        if count > 1:
            entry["detail"] = (
                f"Matched {label} pattern {count} time(s) in column {entry['column']!r} "
                f"(sample: {entry['excerpt']})."
            )
        else:
            entry["detail"] = (
                f"Matched {label} pattern in column {entry['column']!r} ({entry['excerpt']})."
            )
        findings.append(entry)

    for col_name, count in age_over_89_counts.items():
        findings.append(
            {
                "kind": "hipaa_age_over_89",
                "severity": "medium",
                "file": file_label,
                "column": col_name,
                "category": "contextual_pii",
                "match_count": count,
                "detail": (
                    f"Column {col_name!r} has {count} sampled value(s) > 89 "
                    "(HIPAA Safe Harbor requires aggregating ages > 89)."
                ),
                "finding_hash": compute_finding_hash("hipaa_age_over_89", file_label, col_name),
            }
        )

    for col_name, count in exact_date_counts.items():
        if count >= 3:
            findings.append(
                {
                    "kind": "hipaa_exact_date_column",
                    "severity": "medium",
                    "file": file_label,
                    "column": col_name,
                    "category": "contextual_pii",
                    "match_count": count,
                    "detail": (
                        f"Column {col_name!r} contains {count} sampled exact calendar date(s) "
                        "(check HIPAA Safe Harbor date-shifting/year-only rules)."
                    ),
                    "finding_hash": compute_finding_hash(
                        "hipaa_exact_date_column", file_label, col_name
                    ),
                }
            )

    return findings, truncated, None


def _scan_edf_header(fp: Path) -> tuple[list[dict[str, Any]], str | None]:
    """Inspect EDF/BDF fixed 256-byte ASCII header (bytes 8:88 patient ID, 88:168 recording ID)."""
    findings: list[dict[str, Any]] = []
    try:
        with fp.open("rb") as fh:
            hdr = fh.read(256)
        if len(hdr) < 168:
            return findings, None
        patient_id = hdr[8:88].decode("ascii", errors="ignore").strip()
        recording_id = hdr[88:168].decode("ascii", errors="ignore").strip()
        p_norm = re.sub(r"\s+", " ", patient_id.lower()).strip()

        is_flagged = False
        if p_norm and p_norm not in _ANON_HEADER_TOKENS and not p_norm.startswith(("x x x", "sub-", "anon")):
            # Standard space-separated name or DD-MMM-YYYY DOB
            if re.search(r"[a-z]{2,}\s+[a-z]{2,}", patient_id, re.I) or re.search(
                r"\d{2}-[a-z]{3}-\d{4}", patient_id, re.I
            ):
                is_flagged = True
            # EDF+ 4-subfield format: `code sex birthdate name` (e.g. `123456 M X Doe_John`)
            subfields = patient_id.split()
            if not is_flagged and len(subfields) >= 4:
                name_field = subfields[3].strip().lower()
                if (
                    name_field
                    and name_field not in _ANON_HEADER_TOKENS
                    and not name_field.startswith(("anon", "sub-"))
                    and "_" in name_field
                ):
                    is_flagged = True

        if is_flagged:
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
        return findings, None
    except Exception as exc:
        return [], f"edf_read_error_{type(exc).__name__}"


def _scan_dicom_header(fp: Path) -> tuple[list[dict[str, Any]], str | None]:
    """Lightweight stdlib DICOM preamble + Group 0010 / 0008 patient & institution tag scanner."""
    findings: list[dict[str, Any]] = []
    try:
        with fp.open("rb") as fh:
            raw = fh.read(65536)
        if len(raw) < 132 or raw[128:132] != b"DICM":
            return findings, None
        tag_specs = (
            (b"\x10\x00\x10\x00", "PatientName", "high"),
            (b"\x10\x00\x20\x00", "PatientID", "high"),
            (b"\x10\x00\x30\x00", "PatientBirthDate", "high"),
            (b"\x10\x00\x40\x10", "PatientAddress", "high"),
            (b"\x08\x00\x90\x00", "ReferringPhysicianName", "medium"),
            (b"\x08\x00\x80\x00", "InstitutionName", "medium"),
            (b"\x08\x00\x50\x00", "AccessionNumber", "medium"),
        )
        for sig, tag_name, severity in tag_specs:
            idx = raw.find(sig, 132)
            if idx == -1 or idx + 8 > len(raw):
                continue
            vr = raw[idx + 4 : idx + 6]
            if vr in {b"PN", b"LO", b"DA", b"SH", b"CS"}:
                length = int.from_bytes(raw[idx + 6 : idx + 8], "little")
                val_bytes = raw[idx + 8 : idx + 8 + min(length, 128)]
            else:
                length = int.from_bytes(raw[idx + 4 : idx + 8], "little")
                val_bytes = raw[idx + 8 : idx + 8 + min(length, 128)]
            val = val_bytes.decode("latin-1", errors="ignore").strip("\x00 ").strip()
            if (
                val
                and val.lower() not in _ANON_HEADER_TOKENS
                and not val.lower().startswith(("anon", "sub-"))
            ):
                findings.append(
                    {
                        "kind": f"dicom_{tag_name.lower()}",
                        "severity": severity,
                        "file": fp.name,
                        "category": "direct_phi" if severity == "high" else "contextual_pii",
                        "detail": f"DICOM tag {tag_name} is populated (non-anonymous).",
                        "finding_hash": compute_finding_hash("dicom", fp.name, tag_name),
                    }
                )
        return findings, None
    except Exception as exc:
        return [], f"dicom_read_error_{type(exc).__name__}"


def _scan_nifti_header(fp: Path) -> tuple[list[dict[str, Any]], str | None]:
    """Inspect NIfTI (.nii / .nii.gz) 348-byte header `db_name` (18:34) and `descrip` (148:228)."""
    findings: list[dict[str, Any]] = []
    try:
        opener = gzip.open if fp.name.lower().endswith(".nii.gz") else open
        with opener(fp, "rb") as fh:
            hdr = fh.read(348)
        if len(hdr) < 228:
            return findings, None
        db_name = hdr[18:34].decode("latin-1", errors="ignore").strip("\x00 ").strip()
        descrip = hdr[148:228].decode("latin-1", errors="ignore").strip("\x00 ").strip()
        combined = "\n".join(part for part in (db_name, descrip) if part)
        if not combined:
            return findings, None
        for hit in scan_text(combined, file_label=fp.name):
            findings.append({**hit, "file": fp.name})
        if re.search(r"\b(?:patient|name)\s*[:=]\s*[A-Za-z]{2,}", combined, re.I) or re.search(
            r"\b\d{2}-[a-z]{3}-\d{4}\b", combined, re.I
        ):
            findings.append(
                {
                    "kind": "nifti_patient_header",
                    "severity": "high",
                    "file": fp.name,
                    "category": "direct_phi",
                    "detail": "NIfTI header db_name/descrip field may contain patient name or DOB.",
                    "finding_hash": compute_finding_hash("nifti_patient_header", fp.name, "header"),
                }
            )
        return findings, None
    except Exception as exc:
        return [], f"nifti_read_error_{type(exc).__name__}"


def _scan_xlsx_file(
    fp: Path,
    *,
    ignored_columns: set[str] | None = None,
    file_label: str | None = None,
) -> tuple[list[dict[str, Any]], bool, str | None]:
    label = file_label or fp.name
    findings: list[dict[str, Any]] = []
    truncated = False
    try:
        with zipfile.ZipFile(fp, "r") as zf:
            names = set(zf.namelist())
            shared: list[str] = []
            if "xl/sharedStrings.xml" in names:
                with zf.open("xl/sharedStrings.xml", "r") as sh_fp:
                    raw_shared = sh_fp.read(_XLSX_MAX_SHARED_XML_BYTES + 1)
                if len(raw_shared) > _XLSX_MAX_SHARED_XML_BYTES:
                    truncated = True
                    # Extract text nodes safely via regex fallback when XML is truncated mid-tag.
                    shared = re.findall(r"<[^>]*:?t(?:\s[^>]*)?>([^<]+)</[^>]*:?t>", raw_shared[:_XLSX_MAX_SHARED_XML_BYTES].decode("utf-8", errors="ignore"))
                else:
                    root = ET.fromstring(raw_shared)
                    for si in root.iter():
                        if _tag_local(si.tag) == "t" and si.text:
                            shared.append(si.text)
                if len(shared) > _XLSX_MAX_SHARED_STRINGS:
                    truncated = True
                if shared:
                    for hit in scan_text("\n".join(shared[:_XLSX_MAX_SHARED_STRINGS]), file_label=label):
                        findings.append({**hit, "file": label})

            sheet_names = sorted(
                n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")
            )
            all_header_cells: list[str] = []
            for sheet_name in sheet_names:
                with zf.open(sheet_name, "r") as sh_fp:
                    raw_sheet = sh_fp.read(_XLSX_MAX_SHEET_XML_BYTES + 1)
                if len(raw_sheet) > _XLSX_MAX_SHEET_XML_BYTES:
                    truncated = True
                    # Scan only the first row snippet if the sheet XML exceeds the byte cap.
                    snippet = raw_sheet[:_XLSX_MAX_SHEET_XML_BYTES].decode("utf-8", errors="ignore")
                    row_m = re.search(r"<[^>]*:?row(?:\s[^>]*)?>.*?</[^>]*:?row>", snippet, re.S)
                    if not row_m:
                        continue
                    try:
                        sroot = ET.fromstring(f"<sheetData>{row_m.group(0)}</sheetData>")
                    except ET.ParseError:
                        continue
                else:
                    sroot = ET.fromstring(raw_sheet)
                for row in sroot.iter():
                    if _tag_local(row.tag) == "row":
                        for c in row:
                            ctype = c.attrib.get("t", "")
                            for child in c.iter():
                                local = _tag_local(child.tag)
                                if local == "v" and child.text is not None:
                                    if ctype == "s":
                                        idx = int(child.text)
                                        if 0 <= idx < len(shared):
                                            all_header_cells.append(shared[idx])
                                    else:
                                        all_header_cells.append(child.text)
                                    break
                                if local == "t" and child.text:
                                    all_header_cells.append(child.text)
                                    break
                        break
            for hit in scan_columns(
                all_header_cells, ignored_columns=ignored_columns, file_label=label
            ):
                findings.append({**hit, "file": label})
        return findings, truncated, None
    except Exception as exc:
        return [], truncated, f"xlsx_read_error_{type(exc).__name__}"


def _collect_json_keys(obj: Any, out: set[str], *, depth: int = 0, max_depth: int = 8, max_keys: int = 2000) -> None:
    if depth > max_depth or len(out) >= max_keys:
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            if len(out) >= max_keys:
                return
            if isinstance(k, str) and k.strip():
                out.add(k.strip())
            _collect_json_keys(v, out, depth=depth + 1, max_depth=max_depth, max_keys=max_keys)
    elif isinstance(obj, list):
        for item in obj[:200]:
            if len(out) >= max_keys:
                return
            _collect_json_keys(item, out, depth=depth + 1, max_depth=max_depth, max_keys=max_keys)


def _scan_json_file(
    fp: Path,
    *,
    max_text_bytes: int,
    allow_author_emails: bool,
    ignored_columns: set[str] | None,
    file_label: str,
    check_secrets_and_paths: bool,
) -> tuple[list[dict[str, Any]], bool, str | None]:
    findings: list[dict[str, Any]] = []
    truncated = False
    try:
        with fp.open("rb") as jfh:
            raw_bytes = jfh.read(max_text_bytes + 1) if max_text_bytes is not None else jfh.read()
        if max_text_bytes is not None and len(raw_bytes) > max_text_bytes:
            raw = raw_bytes[:max_text_bytes].decode("utf-8", errors="ignore")
            truncated = True
        else:
            raw = raw_bytes.decode("utf-8", errors="ignore")

        keys: set[str] = set()
        if fp.suffix.lower() == ".jsonl":
            for line in raw.splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    _collect_json_keys(json.loads(line), keys)
                except json.JSONDecodeError:
                    continue
        else:
            try:
                _collect_json_keys(json.loads(raw), keys)
            except json.JSONDecodeError:
                pass

        if keys:
            for hit in scan_columns(
                sorted(keys), ignored_columns=ignored_columns, file_label=file_label
            ):
                findings.append({**hit, "file": file_label})

        allow_emails = _is_author_email_allowed(fp, raw, allow_author_emails)
        for hit in scan_text(
            raw,
            allow_emails=allow_emails,
            file_label=file_label,
            check_secrets_and_paths=check_secrets_and_paths,
        ):
            findings.append({**hit, "file": file_label})
        return findings, truncated, None
    except Exception as exc:
        return [], truncated, f"json_read_error_{type(exc).__name__}"


def _scan_parquet_file(
    fp: Path,
    *,
    ignored_columns: set[str] | None,
    file_label: str,
) -> tuple[list[dict[str, Any]], str | None]:
    try:
        import pyarrow.parquet as pq  # type: ignore[import-not-found]
    except ImportError:
        return [], "parquet_reader_not_installed"
    try:
        schema = pq.read_schema(fp)
        cols = [str(name) for name in schema.names]
        hits = scan_columns(cols, ignored_columns=ignored_columns, file_label=file_label)
        return [{**hit, "file": file_label} for hit in hits], None
    except Exception as exc:
        return [], f"parquet_read_error_{type(exc).__name__}"


def _scan_docx_file(
    fp: Path,
    *,
    allow_author_emails: bool = True,
    check_secrets_and_paths: bool = False,
    file_label: str | None = None,
) -> tuple[list[dict[str, Any]], bool, str | None]:
    label = file_label or fp.name
    findings: list[dict[str, Any]] = []
    truncated = False
    try:
        with zipfile.ZipFile(fp, "r") as zf:
            if "word/document.xml" not in zf.namelist():
                return findings, False, None
            with zf.open("word/document.xml", "r") as doc_fp:
                raw_doc = doc_fp.read(2_000_001)
            if len(raw_doc) > 2_000_000:
                truncated = True
                text = " ".join(re.findall(r"<[^>]*:?t(?:\s[^>]*)?>([^<]+)</[^>]*:?t>", raw_doc[:2_000_000].decode("utf-8", errors="ignore")))
            else:
                root = ET.fromstring(raw_doc)
                text = " ".join(el.text for el in root.iter() if _tag_local(el.tag) == "t" and el.text)
            allow_emails = allow_author_emails and (
                "correspond" in text.lower() or "author" in text.lower()
            )
            for hit in scan_text(
                text,
                allow_emails=allow_emails,
                file_label=label,
                check_secrets_and_paths=check_secrets_and_paths,
            ):
                findings.append({**hit, "file": label})
        return findings, truncated, None
    except Exception as exc:
        return [], truncated, f"docx_read_error_{type(exc).__name__}"


def _scan_pdf_file(
    fp: Path,
    *,
    allow_author_emails: bool = True,
    check_secrets_and_paths: bool = False,
    file_label: str | None = None,
) -> tuple[list[dict[str, Any]], bool, str | None]:
    """Scan up to the first 50 pages of a PDF via ``pdftotext``.

    Returns ``(findings, truncated, unscanned_reason)``; when ``unscanned_reason`` is not
    ``None``, the PDF was NOT successfully read and callers must NOT treat it as clean.
    """
    label = file_label or fp.name
    if not shutil.which("pdftotext"):
        return [], False, "pdftotext_not_installed"
    findings: list[dict[str, Any]] = []
    truncated = False
    try:
        proc = subprocess.run(
            ["pdftotext", "-l", "50", "--", str(fp), "-"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return [], False, "pdftotext_timeout"
    except Exception as exc:
        return [], False, f"pdftotext_error_{type(exc).__name__}"

    if proc.returncode != 0:
        return [], False, f"pdftotext_failed_rc_{proc.returncode}"

    stdout = proc.stdout or ""
    if stdout.count("\f") >= 50:
        truncated = True
    non_ws_len = len("".join(stdout.split()))
    try:
        file_size = fp.stat().st_size
    except OSError:
        file_size = 0

    if file_size > 512 and non_ws_len < 20:
        findings.append(
            {
                "kind": "phi_pdf_no_text_layer",
                "severity": "medium",
                "file": label,
                "category": "unscanned_file",
                "detail": (
                    "PDF appears to have no extractable text layer (likely scanned/image-only); "
                    "review manually or run OCR before sharing with cloud agents."
                ),
                "finding_hash": compute_finding_hash(
                    "phi_pdf_no_text_layer", label, _file_content_token(fp)
                ),
            }
        )
        return findings, truncated, None

    if stdout:
        if len(stdout) > 200_000:
            truncated = True
        text = stdout[:200_000]
        allow_emails = allow_author_emails and (
            "correspond" in text.lower() or "author" in text.lower()
        )
        for hit in scan_text(
            text,
            allow_emails=allow_emails,
            file_label=label,
            check_secrets_and_paths=check_secrets_and_paths,
        ):
            findings.append({**hit, "file": label})
    return findings, truncated, None


def _is_author_email_allowed(fp: Path, raw: str, allow_author_emails: bool) -> bool:
    if not allow_author_emails:
        return False
    name_l = fp.name.lower()
    if name_l in {"citation.cff", "dataset_description.json", "cover_letter.md", "cover_letter.txt"}:
        return True
    suffix = fp.suffix.lower()
    if suffix in {".tex", ".md", ".cff", ".rst"}:
        head_l = raw[:4000].lower()
        return any(
            tok in head_l
            for tok in ("correspond", "\\author", "authors:", "affiliation", "orcid", "dear editor")
        )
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
    """Scan filenames, CSV/TSV/XLSX/JSON/Parquet schemas, EDF/DICOM/NIfTI headers, DOCX/PDF, and text files."""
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

    if target.is_file():
        targets = [target]
    else:
        target_res = target.resolve()
        targets = []
        for p in sorted(target.rglob("*")):
            if p.is_symlink() or not p.is_file():
                continue
            try:
                rel_p = p.relative_to(target)
                cur = target
                has_sym = False
                for part in rel_p.parts:
                    cur = cur / part
                    if cur.is_symlink():
                        has_sym = True
                        break
                if has_sym or not p.resolve().is_relative_to(target_res):
                    continue
            except (OSError, ValueError):
                continue
            targets.append(p)
    if max_files is not None and len(targets) > max_files:
        truncated_scan = True
        targets = targets[:max_files]

    for fp in targets:
        rel_label = fp.name if target.is_file() else fp.relative_to(target).as_posix()
        name_hits = scan_columns([fp.stem], ignored_columns=ignored_columns, file_label=rel_label)
        for hit in name_hits:
            raw_findings.append({**hit, "file": rel_label, "kind": "phi_filename"})
        name_l = fp.name.lower()
        suffix = fp.suffix.lower()

        if suffix == ".pdf":
            pdf_hits, pdf_trunc, unscanned_reason = _scan_pdf_file(
                fp,
                allow_author_emails=allow_author_emails,
                check_secrets_and_paths=check_secrets_and_paths,
                file_label=rel_label,
            )
            if pdf_trunc:
                truncated_scan = True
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

        if suffix in {".csv", ".tsv"}:
            csv_hits, csv_trunc, err = _scan_tabular_csv(
                fp,
                delim="\t" if suffix == ".tsv" else ",",
                ignored_columns=ignored_columns,
                file_label=rel_label,
                check_secrets_and_paths=check_secrets_and_paths,
            )
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                if csv_trunc:
                    truncated_scan = True
                raw_findings.extend(csv_hits)
        elif suffix in {".edf", ".bdf"}:
            edf_hits, err = _scan_edf_header(fp)
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                raw_findings.extend({**hit, "file": rel_label} for hit in edf_hits)
        elif suffix in {".dcm", ".dicom"}:
            dcm_hits, err = _scan_dicom_header(fp)
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                raw_findings.extend({**hit, "file": rel_label} for hit in dcm_hits)
        elif name_l.endswith(".nii.gz") or suffix == ".nii":
            nii_hits, err = _scan_nifti_header(fp)
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                raw_findings.extend({**hit, "file": rel_label} for hit in nii_hits)
        elif suffix == ".xlsx":
            xlsx_hits, xlsx_trunc, err = _scan_xlsx_file(
                fp,
                ignored_columns=ignored_columns,
                file_label=rel_label,
            )
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                if xlsx_trunc:
                    truncated_scan = True
                raw_findings.extend({**hit, "file": rel_label} for hit in xlsx_hits)
        elif suffix == ".docx":
            docx_hits, docx_trunc, err = _scan_docx_file(
                fp,
                allow_author_emails=allow_author_emails,
                check_secrets_and_paths=check_secrets_and_paths,
                file_label=rel_label,
            )
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                if docx_trunc:
                    truncated_scan = True
                raw_findings.extend({**hit, "file": rel_label} for hit in docx_hits)
        elif suffix in _JSON_SUFFIXES:
            json_hits, json_trunc, err = _scan_json_file(
                fp,
                max_text_bytes=max_text_bytes,
                allow_author_emails=allow_author_emails,
                ignored_columns=ignored_columns,
                file_label=rel_label,
                check_secrets_and_paths=check_secrets_and_paths,
            )
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                if json_trunc:
                    truncated_scan = True
                raw_findings.extend(json_hits)
        elif suffix == ".parquet":
            pq_hits, err = _scan_parquet_file(
                fp,
                ignored_columns=ignored_columns,
                file_label=rel_label,
            )
            if err is not None:
                unscanned_files.append({"file": rel_label, "reason": err})
            else:
                files_scanned += 1
                raw_findings.extend(pq_hits)
        elif suffix in _BINARY_CONTAINER_SUFFIXES:
            unscanned_files.append({"file": rel_label, "reason": "binary_container_unscanned"})
        elif suffix in _TEXT_SUFFIXES:
            try:
                with fp.open("rb") as tfh:
                    raw_bytes = tfh.read(max_text_bytes + 1) if max_text_bytes is not None else tfh.read()
                if max_text_bytes is not None and len(raw_bytes) > max_text_bytes:
                    raw = raw_bytes[:max_text_bytes].decode("utf-8", errors="ignore")
                    truncated_scan = True
                else:
                    raw = raw_bytes.decode("utf-8", errors="ignore")
                allow_emails = _is_author_email_allowed(fp, raw, allow_author_emails)
                files_scanned += 1
                for hit in scan_text(
                    raw,
                    allow_emails=allow_emails,
                    file_label=rel_label,
                    check_secrets_and_paths=check_secrets_and_paths,
                ):
                    raw_findings.append({**hit, "file": rel_label})
            except Exception as exc:
                unscanned_files.append({"file": rel_label, "reason": f"text_read_error_{type(exc).__name__}"})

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
