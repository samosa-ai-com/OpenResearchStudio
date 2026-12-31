"""Dataset organizer: drag-and-drop ingest, symlinks, HIPAA tiers, PHI governance & rolling batch QC."""

from __future__ import annotations

import asyncio
import csv
import gzip
import json
import os
import shutil
import struct
import subprocess
import sys
import uuid
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.auditors.phi_scanner import scan_path
from openresearchstudio.studio.path_security import atomic_write_bytes, atomic_write_text, slugify
from openresearchstudio.studio.provenance import hash_directory, sha256_file

VALID_TIERS = frozenset({"public", "deidentified", "restricted-phi"})
VALID_STORAGE_MODES = frozenset({"managed", "linked"})
VALID_COLUMN_TAGS = frozenset({"safe", "quasi-id", "phi"})
VALID_PHI_DECISIONS = frozenset({"dismissed_fp", "confirmed_phi", "remediated"})
VALID_ATTESTATION_BASES = frozenset(
    {
        "public_benchmark",
        "hipaa_safe_harbor",
        "expert_determination",
        "synthetic_only",
        "contains_phi_local_only",
        "unspecified",
    }
)
LOCAL_CLEARANCES = frozenset({"local-only", "hipaa-baa-verified"})

_BLOCKED_FS_ROOTS: tuple[Path, ...] = (Path("/proc"), Path("/sys"), Path("/dev"), Path("/etc"))
_WINDOWS_BLOCKED_NAMES = ("windows", "program files", "program files (x86)", "programdata", "system volume information", "$recycle.bin")
_MAX_FALLBACK_COPY_BYTES = 50 * 1024 * 1024
_POINTER_SUFFIX = ".ors-link.json"
_COPY_MANIFEST_SUFFIX = ".ors-copy.json"
_SENSITIVE_BASENAMES = frozenset(
    {
        "master.key",
        "secrets.enc",
        "attestation.key",
        "release_signing.key",
        "state.db",
        "state.db-wal",
        "state.db-shm",
        ".env",
        ".netrc",
        ".pypirc",
        ".npmrc",
    }
)
_SENSITIVE_PARENT_DIRS = frozenset({".ssh", ".gnupg", ".aws"})


def _windows_blocked_prefixes() -> tuple[str, ...]:
    prefixes: list[str] = []
    for env_key in ("SystemRoot", "WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"):
        val = os.environ.get(env_key, "").strip()
        if val:
            prefixes.append(val.replace("\\", "/").rstrip("/").lower())
    for fallback in (
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
        "c:/programdata",
    ):
        if fallback not in prefixes:
            prefixes.append(fallback)
    return tuple(prefixes)


def _is_blocked_fs_path(path: Path | str, *, platform: str | None = None) -> bool:
    plat = sys.platform if platform is None else platform
    raw = str(path)
    norm_win = raw.replace("\\", "/").rstrip("/").lower()
    if plat == "win32" or (len(norm_win) >= 2 and norm_win[1] == ":" and norm_win[0].isalpha()):
        for prefix in _windows_blocked_prefixes():
            if norm_win == prefix or norm_win.startswith(prefix + "/"):
                return True
        parts = [p for p in norm_win.split("/") if p]
        if len(parts) >= 2 and parts[1] in _WINDOWS_BLOCKED_NAMES:
            return True
        return False

    p_obj = path if isinstance(path, Path) else Path(raw)
    for root in _BLOCKED_FS_ROOTS:
        if p_obj == root or p_obj.is_relative_to(root):
            return True
    return False


def _is_sensitive_fs_path(path: Path) -> bool:
    name_l = path.name.lower()
    if name_l in _SENSITIVE_BASENAMES:
        return True
    parent_names = {p.lower() for p in path.parts[:-1]}
    if parent_names & _SENSITIVE_PARENT_DIRS:
        if path.suffix.lower() in {".pem", ".key"}:
            return True
        parent_l = path.parent.name.lower()
        if parent_l == ".ssh" and (
            name_l.startswith("id_")
            or name_l in {"authorized_keys", "config", "known_hosts"}
        ):
            return True
        if parent_l == ".aws" and name_l in {"credentials", "config"}:
            return True
        if parent_l == ".gnupg" and (
            name_l.startswith("secring") or name_l.startswith("private-keys")
        ):
            return True
    return False


_INTERNAL_DATA_SUBDIRS = frozenset(
    {"backups", "diagnostics", "memory", "custom_skills", "custom_journals"}
)


def _check_safe_local_path(resolved: Path, *, data_dir: Path | None = None) -> None:
    if _is_blocked_fs_path(resolved):
        raise PermissionError(f"Access to system path is blocked: {resolved}")
    if _is_sensitive_fs_path(resolved):
        raise PermissionError(f"Access to sensitive secret file is blocked: {resolved}")
    if data_dir is not None:
        dd_res = data_dir.resolve()
        if resolved == dd_res:
            raise PermissionError(
                f"Access to internal Studio data directory root is blocked: {resolved}"
            )
        if resolved.is_relative_to(dd_res):
            rel_top = resolved.relative_to(dd_res).parts[0].lower()
            if rel_top in _INTERNAL_DATA_SUBDIRS:
                raise PermissionError(
                    f"Access to internal Studio data directory path is blocked: {resolved}"
                )


def browse_local_fs(
    raw_path: str | None = None,
    *,
    show_hidden: bool = False,
    data_dir: Path | None = None,
    max_entries: int = 500,
) -> dict[str, Any]:
    """Browse directories on the local workstation safely for visual dataset selection."""
    home = Path.home().resolve()
    target = Path(raw_path).expanduser().resolve() if raw_path else home
    _check_safe_local_path(target)
    if not target.exists():
        raise FileNotFoundError(f"Directory not found: {target}")
    if not target.is_dir():
        raise NotADirectoryError(f"Path is not a directory: {target}")

    breadcrumbs: list[dict[str, str]] = []
    parts = target.parts
    if parts:
        acc = Path(parts[0])
        breadcrumbs.append({"name": parts[0], "path": str(acc)})
        for part in parts[1:]:
            acc = acc / part
            breadcrumbs.append({"name": part, "path": str(acc)})

    quick_roots: list[dict[str, str]] = [{"label": "Home", "path": str(home)}]
    seen_roots = {str(home)}
    if sys.platform == "win32":
        win_mounts: list[str] = []
        try:
            import psutil

            for part in psutil.disk_partitions(all=False):
                if part.mountpoint:
                    win_mounts.append(part.mountpoint)
        except Exception:
            pass
        if not win_mounts:
            for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ":
                drive = f"{letter}:\\"
                if Path(drive).exists():
                    win_mounts.append(drive)
        for mnt in sorted(set(win_mounts)):
            if mnt not in seen_roots:
                quick_roots.append({"label": mnt, "path": mnt})
                seen_roots.add(mnt)
    elif sys.platform == "darwin":
        vol_base = Path("/Volumes")
        if vol_base.exists() and vol_base.is_dir():
            try:
                for child in sorted(vol_base.iterdir()):
                    if child.is_dir() and str(child) not in seen_roots:
                        quick_roots.append({"label": child.name, "path": str(child)})
                        seen_roots.add(str(child))
            except OSError:
                pass
    else:
        for base in (Path("/mnt"), Path("/media")):
            if base.exists() and base.is_dir():
                try:
                    for child in sorted(base.iterdir()):
                        if child.is_dir() and str(child) not in seen_roots:
                            quick_roots.append({"label": str(child), "path": str(child)})
                            seen_roots.add(str(child))
                except OSError:
                    pass
    if data_dir is not None:
        resolved_data = str(data_dir.resolve())
        if resolved_data not in seen_roots:
            quick_roots.append({"label": "Studio Data", "path": resolved_data})

    collected: list[dict[str, Any]] = []
    with os.scandir(target) as it:
        for entry in it:
            name = entry.name
            if not show_hidden and name.startswith("."):
                continue
            entry_path = target / name
            if _is_blocked_fs_path(entry_path) or _is_sensitive_fs_path(entry_path):
                continue
            try:
                is_dir = entry.is_dir(follow_symlinks=True)
                st = entry.stat(follow_symlinks=True)
                size_bytes = 0 if is_dir else int(st.st_size)
                modified_at = (
                    datetime.fromtimestamp(st.st_mtime, tz=UTC)
                    .isoformat(timespec="seconds")
                    .replace("+00:00", "Z")
                )
            except OSError:
                continue
            collected.append(
                {
                    "name": name,
                    "path": str(entry_path),
                    "is_dir": is_dir,
                    "size_bytes": size_bytes,
                    "ext": "" if is_dir else Path(name).suffix.lower(),
                    "modified_at": modified_at,
                }
            )

    collected.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))
    truncated = len(collected) > max_entries
    return {
        "current_path": str(target),
        "parent_path": str(target.parent) if target.parent != target else None,
        "breadcrumbs": breadcrumbs,
        "quick_roots": quick_roots,
        "entries": collected[:max_entries],
        "truncated": truncated,
    }


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _extract_xlsx_schema(fp: Path, *, max_rows: int = 5) -> dict[str, Any]:
    with zipfile.ZipFile(fp, "r") as zf:
        names = set(zf.namelist())
        shared: list[str] = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(zf.read("xl/sharedStrings.xml")[:1_000_000])
            for si in root.iter():
                if si.tag.endswith("}t") and si.text:
                    shared.append(si.text)
        sheets = sorted(n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
        if not sheets:
            return {"format": ".xlsx", "primary_file": fp.name, "columns": [], "sample_rows": []}
        sroot = ET.fromstring(zf.read(sheets[0])[:500_000])
        rows: list[list[str]] = []
        for row_el in sroot.iter():
            if not row_el.tag.endswith("}row"):
                continue
            vals: list[str] = []
            for c in row_el:
                ctype = c.attrib.get("t", "")
                val = ""
                for child in c.iter():
                    if child.tag.endswith("}v") and child.text is not None:
                        if ctype == "s":
                            idx = int(child.text)
                            val = shared[idx] if 0 <= idx < len(shared) else ""
                        else:
                            val = child.text
                        break
                    if child.tag.endswith("}t") and child.text:
                        val = child.text
                        break
                vals.append(val)
            rows.append(vals)
            if len(rows) >= max_rows + 1:
                break
        header = rows[0] if rows else []
        return {
            "format": ".xlsx",
            "primary_file": fp.name,
            "columns": header,
            "sample_rows": rows[1 : max_rows + 1],
        }


def _extract_json_schema(fp: Path, *, max_rows: int = 5) -> dict[str, Any]:
    raw = fp.read_bytes()[:200_000].decode("utf-8", errors="ignore")
    if fp.suffix.lower() == ".jsonl":
        items = [json.loads(ln) for ln in raw.splitlines() if ln.strip()][:max_rows]
    else:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            items = parsed[:max_rows]
        elif isinstance(parsed, dict):
            return {
                "format": fp.suffix.lower(),
                "primary_file": fp.name,
                "columns": list(parsed.keys())[:100],
                "sample_rows": [],
            }
        else:
            return {"format": fp.suffix.lower(), "primary_file": fp.name, "columns": [], "sample_rows": []}
    if items and isinstance(items[0], dict):
        cols = list(items[0].keys())[:100]
        sample_rows = [[str(it.get(c, ""))[:120] for c in cols] for it in items if isinstance(it, dict)]
        return {"format": fp.suffix.lower(), "primary_file": fp.name, "columns": cols, "sample_rows": sample_rows}
    return {"format": fp.suffix.lower(), "primary_file": fp.name, "columns": [], "sample_rows": []}


def _extract_edf_schema(fp: Path) -> dict[str, Any]:
    with fp.open("rb") as fh:
        hdr = fh.read(256)
        if len(hdr) < 256:
            return {"format": fp.suffix.lower(), "primary_file": fp.name, "columns": [], "sample_rows": []}
        n_records = int(hdr[236:244].decode("ascii", errors="ignore").strip() or 0)
        dur_rec = float(hdr[244:252].decode("ascii", errors="ignore").strip() or 0)
        n_sig = int(hdr[252:256].decode("ascii", errors="ignore").strip() or 0)
        labels_raw = fh.read(16 * max(0, min(n_sig, 512)))
    labels = [labels_raw[i * 16 : (i + 1) * 16].decode("ascii", errors="ignore").strip() for i in range(max(0, min(n_sig, 512)))]
    return {
        "format": fp.suffix.lower(),
        "primary_file": fp.name,
        "columns": labels,
        "sample_rows": [],
        "signal_count": n_sig,
        "duration_s": round(n_records * dur_rec, 2) if n_records > 0 else None,
    }


def _extract_nifti_schema(fp: Path) -> dict[str, Any]:
    opener = gzip.open if fp.name.lower().endswith(".nii.gz") else open
    with opener(fp, "rb") as fh:
        hdr = fh.read(348)
    if len(hdr) < 112:
        return {"format": ".nii", "primary_file": fp.name, "columns": [], "sample_rows": []}
    sizeof_hdr = struct.unpack("<i", hdr[:4])[0]
    endian = "<" if sizeof_hdr == 348 else ">"
    dims = struct.unpack(f"{endian}8h", hdr[40:56])
    ndim = max(0, min(7, dims[0]))
    datatype = struct.unpack(f"{endian}h", hdr[70:72])[0]
    pixdim = struct.unpack(f"{endian}8f", hdr[76:108])
    return {
        "format": ".nii.gz" if fp.name.lower().endswith(".nii.gz") else ".nii",
        "primary_file": fp.name,
        "columns": [],
        "sample_rows": [],
        "shape": list(dims[1 : 1 + ndim]),
        "voxel_size": [round(float(v), 4) for v in pixdim[1 : 1 + min(3, ndim)]],
        "datatype_code": datatype,
    }


def extract_tabular_schema(target: Path, *, max_rows: int = 5) -> dict[str, Any]:
    """Return lightweight metadata, column names, and bounded row preview for tabular/biomedical files."""
    if target.is_file():
        candidates = [target]
    elif target.is_dir():
        candidates = sorted(p for p in target.rglob("*") if p.is_file())
    else:
        return {"format": "unknown", "columns": [], "sample_rows": []}

    inv_counts = dict(sorted(Counter((p.suffix.lower() or "<no_ext>") for p in candidates).items()))
    inv_meta: dict[str, Any] = {"file_inventory": inv_counts, "total_files": len(candidates)}

    tabular = [p for p in candidates if p.suffix.lower() in {".csv", ".tsv", ".xlsx", ".json", ".jsonl"}]
    if tabular:
        fp = tabular[0]
        suf = fp.suffix.lower()
        try:
            if suf in {".csv", ".tsv"}:
                delim = "\t" if suf == ".tsv" else ","
                with fp.open("r", encoding="utf-8", errors="ignore") as handle:
                    reader = csv.reader(handle, delimiter=delim)
                    header = next(reader, [])
                    rows = []
                    for idx, r in enumerate(reader):
                        if idx >= max_rows:
                            break
                        rows.append(r)
                return {
                    "format": suf,
                    "primary_file": fp.name,
                    "columns": header,
                    "sample_rows": rows,
                    **inv_meta,
                }
            if suf == ".xlsx":
                return {**_extract_xlsx_schema(fp, max_rows=max_rows), **inv_meta}
            return {**_extract_json_schema(fp, max_rows=max_rows), **inv_meta}
        except Exception:
            return {"format": suf, "primary_file": fp.name, "columns": [], "sample_rows": [], **inv_meta}

    # Biomedical / imaging fallbacks (stdlib headers)
    for fp in candidates:
        name_l = fp.name.lower()
        suf = fp.suffix.lower()
        try:
            if suf in {".edf", ".bdf"}:
                return {**_extract_edf_schema(fp), **inv_meta}
            if name_l.endswith(".nii.gz") or suf == ".nii":
                return {**_extract_nifti_schema(fp), **inv_meta}
            if suf in {".dcm", ".dicom"}:
                return {"format": ".dcm", "primary_file": fp.name, "columns": [], "sample_rows": [], "modality_note": "DICOM imaging file (header scanned for Group 0010 PHI tags)", **inv_meta}
            if suf in {".parquet", ".h5", ".hdf5", ".mat"}:
                return {"format": suf, "primary_file": fp.name, "columns": [], "sample_rows": [], "modality_note": f"Binary scientific container ({suf}) — install optional reader (pyarrow/h5py/scipy) in project .venv for full schema.", **inv_meta}
        except Exception:
            continue

    return {"format": target.suffix.lower() if target.is_file() else "directory", "columns": [], "sample_rows": [], **inv_meta}


def _dir_size_bounded(root: Path, limit_bytes: int) -> int:
    total = 0
    for fp in root.rglob("*"):
        if fp.is_file():
            try:
                total += fp.stat().st_size
            except OSError:
                continue
            if total > limit_bytes:
                return total
    return total


def _copy_manifest(root: Path) -> dict[str, str]:
    """Map each file under ``root`` (or ``root`` itself, keyed ``"."``) to its SHA-256."""
    if root.is_file():
        return {".": sha256_file(root)[0]}
    return {
        fp.relative_to(root).as_posix(): sha256_file(fp)[0]
        for fp in sorted(root.rglob("*"))
        if fp.is_file()
    }


def _link_dataset_into_project(project_root: Path, dataset_id: str, name: str, local_path: Path) -> None:
    """Expose a dataset under ``<project>/data/`` without modifying the original files.

    Prefers a symlink. Where symlinks are not permitted (Windows without Developer Mode) it
    falls back to a hard link or junction, then a small copy, then a JSON pointer. Copies get
    a manifest so that unlinking can tell them apart from files the user has since changed.
    """
    link_dir = project_root / "data"
    link_dir.mkdir(parents=True, exist_ok=True)
    link_name = f"{slugify(name, fallback='dataset')}-{dataset_id[:8]}"
    link_path = link_dir / link_name
    pointer_path = link_dir / f"{link_name}{_POINTER_SUFFIX}"
    if link_path.is_symlink() or link_path.exists() or pointer_path.exists():
        return
    try:
        os.symlink(local_path, link_path)
        return
    except OSError:
        pass

    if local_path.is_file():
        try:
            os.link(local_path, link_path)
            return
        except OSError:
            size_bytes = local_path.stat().st_size
    elif local_path.is_dir():
        if sys.platform == "win32":
            proc = subprocess.run(
                ["cmd", "/c", "mklink", "/J", str(link_path), str(local_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
            if proc.returncode == 0 and link_path.exists():
                return
        size_bytes = _dir_size_bounded(local_path, _MAX_FALLBACK_COPY_BYTES)
    else:
        return

    if size_bytes <= _MAX_FALLBACK_COPY_BYTES:
        if local_path.is_dir():
            shutil.copytree(local_path, link_path)
        else:
            shutil.copy2(local_path, link_path)
        manifest_path = link_dir / f"{link_name}{_COPY_MANIFEST_SUFFIX}"
        atomic_write_text(manifest_path, json.dumps({"files": _copy_manifest(link_path)}, indent=2) + "\n")
        return

    pointer_payload = {
        "target_path": str(local_path),
        "dataset_id": dataset_id,
        "name": name,
    }
    atomic_write_text(pointer_path, json.dumps(pointer_payload, indent=2) + "\n")


def _is_unmodified_copy(entry: Path, manifest_path: Path) -> bool:
    """True only when ``entry`` still matches the manifest written when Studio copied it."""
    try:
        recorded = json.loads(manifest_path.read_text(encoding="utf-8"))["files"]
        return bool(recorded == _copy_manifest(entry))
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _set_aside_local_copy(entry: Path) -> Path:
    """Rename a copy holding user changes so it is kept but no longer treated as the link."""
    base = f"{entry.name}-local-changes"
    kept = entry.with_name(base)
    counter = 2
    while kept.exists():
        kept = entry.with_name(f"{base}-{counter}")
        counter += 1
    entry.rename(kept)
    return kept


def _unlink_dataset_from_project(project_root: Path, dataset_id: str) -> list[str]:
    """Remove Studio's link to a dataset and return project-relative paths that were kept.

    Links and untouched copies are removed. Anything that may hold the only copy of the user's
    work (edited copies, or files Studio has no record of copying) is renamed and kept.
    """
    data_dir = project_root / "data"
    if not data_dir.exists():
        return []
    suffix = f"-{dataset_id[:8]}"
    kept: list[str] = []
    for entry in list(data_dir.iterdir()):
        if entry.name.endswith(f"{suffix}{_POINTER_SUFFIX}") and entry.is_file():
            entry.unlink(missing_ok=True)
            continue
        if not entry.name.endswith(suffix):
            continue
        if entry.is_symlink():
            entry.unlink(missing_ok=True)
            continue
        if entry.is_junction():
            os.rmdir(entry)
            continue

        manifest_path = entry.with_name(f"{entry.name}{_COPY_MANIFEST_SUFFIX}")
        is_hard_link = entry.is_file() and entry.stat().st_nlink > 1
        if is_hard_link:
            entry.unlink()
        elif _is_unmodified_copy(entry, manifest_path):
            if entry.is_dir():
                shutil.rmtree(entry)
            else:
                entry.unlink()
        else:
            kept.append(_set_aside_local_copy(entry).relative_to(project_root).as_posix())
        manifest_path.unlink(missing_ok=True)
    return kept


def _normalize_phi_attestation(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not raw:
        return {}
    basis = str(raw.get("basis", "unspecified")).strip()
    if basis not in VALID_ATTESTATION_BASES:
        raise ValueError(f"Invalid phi_attestation basis {basis!r}; expected one of {sorted(VALID_ATTESTATION_BASES)}.")
    return {
        "basis": basis,
        "note": str(raw.get("note", "")).strip()[:500],
        "attested_at": raw.get("attested_at") or _utc_now_iso(),
        "attested_by": str(raw.get("attested_by", "human")),
    }


def _normalize_column_tags(raw: dict[str, str] | None) -> dict[str, str]:
    if not raw:
        return {}
    out: dict[str, str] = {}
    for col, tag in raw.items():
        c = str(col).strip()
        t = str(tag).strip().lower()
        if not c:
            continue
        if t not in VALID_COLUMN_TAGS:
            raise ValueError(f"Invalid column tag {t!r} for {c!r}; expected one of {sorted(VALID_COLUMN_TAGS)}.")
        out[c] = t
    return out


def _ingest_scan_sync(dest_dir: Path, *, extract_zip: bool = False) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    if extract_zip:
        for zpath in list(dest_dir.glob("*.zip")):
            try:
                with zipfile.ZipFile(zpath, "r") as zf:
                    for member in zf.namelist():
                        target = (dest_dir / member).resolve()
                        if target.is_relative_to(dest_dir):
                            zf.extract(member, dest_dir)
            except Exception:
                pass
    hashed = hash_directory(dest_dir)
    schema = extract_tabular_schema(dest_dir)
    phi_res = scan_path(dest_dir)
    return hashed, schema, phi_res


async def ingest_uploaded_dataset(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    attestation: AttestationService,
    project_id: str | None,
    name: str,
    filename: str,
    raw_bytes: bytes | None = None,
    temp_file_path: Path | None = None,
    privacy_tier: str = "deidentified",
    phi_attestation: dict[str, Any] | None = None,
    ingested_by: str = "human",
    source_kind: str = "local_upload",
    source_ref: str = "",
) -> dict[str, Any]:
    """Ingest uploaded bytes or streamed temp file into `<data_dir>/datasets/<id>/`."""
    if privacy_tier not in VALID_TIERS:
        raise ValueError(f"Invalid privacy_tier: {privacy_tier!r}")
    norm_att = _normalize_phi_attestation(phi_attestation)
    dataset_id = str(uuid.uuid4())
    dest_dir = (data_dir / "datasets" / dataset_id).resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)
    safe_name = Path(filename).name or "dataset.bin"
    out_file = dest_dir / safe_name

    if temp_file_path is not None:
        await asyncio.to_thread(shutil.move, str(temp_file_path), str(out_file))
    elif raw_bytes is not None:
        await asyncio.to_thread(atomic_write_bytes, out_file, raw_bytes)
    else:
        raise ValueError("Either raw_bytes or temp_file_path must be provided.")

    hashed, schema, phi_res = await asyncio.to_thread(
        _ingest_scan_sync,
        dest_dir,
        extract_zip=safe_name.lower().endswith(".zip"),
    )
    now = _utc_now_iso()
    sig = attestation.sign(
        {
            "action": "dataset_upload",
            "dataset_id": dataset_id,
            "sha256_root": hashed["root_hash"],
            "privacy_tier": privacy_tier,
            "ingested_by": ingested_by,
        }
    )

    await conn.execute(
        """
        INSERT INTO datasets (
            id, name, source_kind, source_ref, storage_mode, local_path,
            privacy_tier, sha256_root, size_bytes, file_count,
            schema_json, phi_findings_json, phi_attestation_json, column_tags_json,
            attestation_sig, ingested_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'managed', ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
        """,
        (
            dataset_id,
            name,
            source_kind,
            source_ref or safe_name,
            str(dest_dir),
            privacy_tier,
            hashed["root_hash"],
            hashed["bytes_hashed"],
            hashed["file_count"],
            json.dumps(schema),
            json.dumps(phi_res["findings"]),
            json.dumps(norm_att),
            sig,
            ingested_by,
            now,
            now,
        ),
    )
    if project_id:
        await attach_dataset_to_project(conn, project_id=project_id, dataset_id=dataset_id)
    await conn.commit()
    return await get_dataset(conn, dataset_id, allow_raw_rows=True)


def _link_scan_sync(resolved: Path) -> tuple[str, int, int, str | None, dict[str, Any], dict[str, Any]]:
    file_sha256: str | None = None
    if resolved.is_dir():
        hashed = hash_directory(resolved)
        root_hash = hashed["root_hash"]
        size_bytes = hashed["bytes_hashed"]
        file_count = hashed["file_count"]
    else:
        st = resolved.stat()
        file_sha256, _ = sha256_file(resolved)
        root_hash = file_sha256
        size_bytes = st.st_size
        file_count = 1
    schema = extract_tabular_schema(resolved)
    phi_res = scan_path(resolved)
    return root_hash, size_bytes, file_count, file_sha256, schema, phi_res


async def link_local_dataset(
    conn: aiosqlite.Connection,
    *,
    attestation: AttestationService,
    project_id: str | None,
    name: str,
    local_path: Path,
    data_dir: Path | None = None,
    privacy_tier: str = "deidentified",
    phi_attestation: dict[str, Any] | None = None,
    ingested_by: str = "human",
) -> dict[str, Any]:
    """Register an existing local directory/file as a read-only symlinked dataset."""
    if privacy_tier not in VALID_TIERS:
        raise ValueError(f"Invalid privacy_tier: {privacy_tier!r}")
    norm_att = _normalize_phi_attestation(phi_attestation)
    resolved = local_path.expanduser().resolve()
    _check_safe_local_path(resolved, data_dir=data_dir)
    if not resolved.exists():
        raise FileNotFoundError(f"Dataset path not found: {resolved}")
    dataset_id = str(uuid.uuid4())
    root_hash, size_bytes, file_count, file_sha256, schema, phi_res = await asyncio.to_thread(_link_scan_sync, resolved)
    now = _utc_now_iso()
    sig = attestation.sign(
        {
            "action": "dataset_link",
            "dataset_id": dataset_id,
            "sha256_root": root_hash,
            "privacy_tier": privacy_tier,
            "ingested_by": ingested_by,
        }
    )
    await conn.execute(
        """
        INSERT INTO datasets (
            id, name, source_kind, source_ref, storage_mode, local_path,
            privacy_tier, sha256_root, size_bytes, file_count,
            schema_json, phi_findings_json, phi_attestation_json, column_tags_json,
            attestation_sig, ingested_by, created_at, updated_at
        ) VALUES (?, ?, 'linked_path', ?, 'linked', ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
        """,
        (
            dataset_id,
            name,
            str(resolved),
            str(resolved),
            privacy_tier,
            root_hash,
            size_bytes,
            file_count,
            json.dumps(schema),
            json.dumps(phi_res["findings"]),
            json.dumps(norm_att),
            sig,
            ingested_by,
            now,
            now,
        ),
    )
    if project_id:
        await attach_dataset_to_project(conn, project_id=project_id, dataset_id=dataset_id)
    await conn.commit()
    result = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    result["sha256_note"] = (
        "sha256_root is a manifest tree hash over relative paths + file SHA-256s for directories, "
        "and the exact file SHA-256 digest for single-file linked datasets."
    )
    if file_sha256 is not None:
        result["file_sha256"] = file_sha256
    return result


def _copy_and_scan_sync(resolved: Path, dest_dir: Path) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    dest_dir.mkdir(parents=True, exist_ok=True)
    if resolved.is_file():
        shutil.copy2(resolved, dest_dir / resolved.name)
    else:
        def _ignore_sensitive(directory: str, names: list[str]) -> set[str]:
            dp = Path(directory)
            ignored: set[str] = set()
            for nm in names:
                cand = dp / nm
                if _is_blocked_fs_path(cand) or _is_sensitive_fs_path(cand):
                    ignored.add(nm)
            return ignored

        target_subdir = dest_dir / resolved.name
        shutil.copytree(resolved, target_subdir, symlinks=False, ignore=_ignore_sensitive)
    return _ingest_scan_sync(dest_dir, extract_zip=False)


async def copy_local_dataset(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    attestation: AttestationService,
    project_id: str | None,
    name: str,
    local_path: Path,
    privacy_tier: str = "deidentified",
    phi_attestation: dict[str, Any] | None = None,
    ingested_by: str = "human",
) -> dict[str, Any]:
    """Safely copy an existing local file or directory into Studio's managed dataset store."""
    if privacy_tier not in VALID_TIERS:
        raise ValueError(f"Invalid privacy_tier: {privacy_tier!r}")
    norm_att = _normalize_phi_attestation(phi_attestation)
    resolved = local_path.expanduser().resolve()
    _check_safe_local_path(resolved, data_dir=data_dir)
    if not resolved.exists():
        raise FileNotFoundError(f"Dataset path not found: {resolved}")

    dataset_id = str(uuid.uuid4())
    dest_dir = (data_dir / "datasets" / dataset_id).resolve()
    if resolved.is_dir() and dest_dir.is_relative_to(resolved):
        raise ValueError("Cannot copy a parent directory containing Studio's dataset store.")

    hashed, schema, phi_res = await asyncio.to_thread(_copy_and_scan_sync, resolved, dest_dir)
    now = _utc_now_iso()
    sig = attestation.sign(
        {
            "action": "dataset_copy",
            "dataset_id": dataset_id,
            "sha256_root": hashed["root_hash"],
            "privacy_tier": privacy_tier,
            "ingested_by": ingested_by,
        }
    )

    await conn.execute(
        """
        INSERT INTO datasets (
            id, name, source_kind, source_ref, storage_mode, local_path,
            privacy_tier, sha256_root, size_bytes, file_count,
            schema_json, phi_findings_json, phi_attestation_json, column_tags_json,
            attestation_sig, ingested_by, created_at, updated_at
        ) VALUES (?, ?, 'local_copy', ?, 'managed', ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
        """,
        (
            dataset_id,
            name,
            str(resolved),
            str(dest_dir),
            privacy_tier,
            hashed["root_hash"],
            hashed["bytes_hashed"],
            hashed["file_count"],
            json.dumps(schema),
            json.dumps(phi_res["findings"]),
            json.dumps(norm_att),
            sig,
            ingested_by,
            now,
            now,
        ),
    )
    if project_id:
        await attach_dataset_to_project(conn, project_id=project_id, dataset_id=dataset_id)
    await conn.commit()
    return await get_dataset(conn, dataset_id, allow_raw_rows=True)


async def attach_dataset_to_project(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    dataset_id: str,
    role: str = "primary",
) -> None:
    cur = await conn.execute("SELECT root_path FROM projects WHERE id = ?", (project_id,))
    proj = await cur.fetchone()
    await cur.close()
    cur2 = await conn.execute("SELECT name, local_path FROM datasets WHERE id = ?", (dataset_id,))
    ds = await cur2.fetchone()
    await cur2.close()
    if proj is None or ds is None:
        raise KeyError("Project or dataset not found.")
    await conn.execute(
        """
        INSERT OR REPLACE INTO project_datasets (project_id, dataset_id, role, notes, attached_at)
        VALUES (?, ?, ?, '', ?)
        """,
        (project_id, dataset_id, role or "primary", _utc_now_iso()),
    )
    _link_dataset_into_project(Path(proj["root_path"]), dataset_id, ds["name"], Path(ds["local_path"]))
    await conn.commit()


async def detach_dataset_from_project(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    dataset_id: str,
) -> dict[str, Any]:
    cur = await conn.execute("SELECT root_path FROM projects WHERE id = ?", (project_id,))
    proj = await cur.fetchone()
    await cur.close()
    if proj is None:
        raise KeyError(f"Project not found: {project_id!r}")
    kept = _unlink_dataset_from_project(Path(proj["root_path"]), dataset_id)
    await conn.execute(
        "DELETE FROM project_datasets WHERE project_id = ? AND dataset_id = ?",
        (project_id, dataset_id),
    )
    await conn.commit()
    return {
        "detached": True,
        "project_id": project_id,
        "dataset_id": dataset_id,
        "kept_local_copies": kept,
    }


async def update_dataset(
    conn: aiosqlite.Connection,
    *,
    dataset_id: str,
    name: str | None = None,
    privacy_tier: str | None = None,
    phi_attestation: dict[str, Any] | None = None,
    column_tags: dict[str, str] | None = None,
    rationale: str = "",
    attestation: AttestationService | None = None,
    actor: str = "human",
) -> dict[str, Any]:
    """Update mutable dataset metadata, privacy tier (audited on downgrade), attestation & column tags."""
    existing = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    new_name = existing["name"]
    old_tier = existing["privacy_tier"]
    new_tier = old_tier
    new_att = existing.get("phi_attestation") or {}
    new_tags = dict(existing.get("column_tags") or {})

    if name is not None:
        cleaned = name.strip()
        if not cleaned or len(cleaned) > 180:
            raise ValueError("Dataset name must be between 1 and 180 characters.")
        new_name = cleaned
    if privacy_tier is not None:
        pt = privacy_tier.strip()
        if pt not in VALID_TIERS:
            raise ValueError(f"Invalid privacy_tier: {privacy_tier!r}. Must be one of {sorted(VALID_TIERS)}.")
        new_tier = pt
    if phi_attestation is not None:
        new_att = _normalize_phi_attestation(phi_attestation)
    if column_tags is not None:
        new_tags.update(_normalize_column_tags(column_tags))

    now = _utc_now_iso()
    if old_tier == "restricted-phi" and new_tier != "restricted-phi" and attestation is not None:
        payload = {
            "action": "phi_tier_change",
            "dataset_id": dataset_id,
            "from_tier": old_tier,
            "to_tier": new_tier,
            "rationale": rationale.strip()[:500],
            "actor": actor,
            "at": now,
        }
        sig = attestation.sign(payload)
        await conn.execute(
            """
            INSERT INTO attestations (id, project_id, action_type, subject_id, actor, payload_json, signature_hmac, key_fp, created_at)
            VALUES (?, ?, 'phi_tier_change', ?, ?, ?, ?, ?, ?)
            """,
            (
                str(uuid.uuid4()),
                existing["projects"][0]["project_id"] if existing.get("projects") else None,
                dataset_id,
                actor,
                json.dumps(payload),
                sig,
                attestation.key_fingerprint,
                now,
            ),
        )

    await conn.execute(
        """
        UPDATE datasets
        SET name = ?, privacy_tier = ?, phi_attestation_json = ?, column_tags_json = ?, updated_at = ?
        WHERE id = ?
        """,
        (new_name, new_tier, json.dumps(new_att), json.dumps(new_tags), now, dataset_id),
    )
    await conn.commit()
    return await get_dataset(conn, dataset_id, allow_raw_rows=True)


async def decide_dataset_phi_finding(
    conn: aiosqlite.Connection,
    *,
    dataset_id: str,
    finding_hash: str,
    decision: str,
    note: str = "",
    column: str | None = None,
    escalate_dataset: bool = False,
    decided_by: str = "human",
) -> dict[str, Any]:
    """Record a human disposition for a specific PHI scanner finding."""
    if decision not in VALID_PHI_DECISIONS:
        raise ValueError(f"Invalid decision {decision!r}; expected one of {sorted(VALID_PHI_DECISIONS)}.")
    existing = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO dataset_phi_reviews (dataset_id, finding_hash, decision, note, decided_by, decided_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(dataset_id, finding_hash) DO UPDATE SET
            decision = excluded.decision,
            note = excluded.note,
            decided_by = excluded.decided_by,
            decided_at = excluded.decided_at
        """,
        (dataset_id, finding_hash, decision, note.strip()[:500], decided_by, now),
    )
    col_tags = dict(existing.get("column_tags") or {})
    if column:
        if decision == "dismissed_fp":
            col_tags[column] = "safe"
        elif decision == "confirmed_phi":
            col_tags[column] = "phi"
    new_tier = existing["privacy_tier"]
    if decision == "confirmed_phi" and escalate_dataset:
        new_tier = "restricted-phi"
    await conn.execute(
        "UPDATE datasets SET privacy_tier = ?, column_tags_json = ?, updated_at = ? WHERE id = ?",
        (new_tier, json.dumps(col_tags), now, dataset_id),
    )
    await conn.commit()
    return await get_dataset(conn, dataset_id, allow_raw_rows=True)


async def rescan_dataset_phi(conn: aiosqlite.Connection, *, dataset_id: str) -> dict[str, Any]:
    """Re-run PHI scanner on a dataset while preserving prior human finding dispositions."""
    existing = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    target = Path(existing["local_path"])
    if not target.exists():
        raise FileNotFoundError(f"Dataset path missing on disk: {target}")
    col_tags = existing.get("column_tags") or {}
    safe_cols = {c for c, t in col_tags.items() if t == "safe"}
    scan_res = await asyncio.to_thread(scan_path, target, ignored_columns=safe_cols)
    await conn.execute(
        "UPDATE datasets SET phi_findings_json = ?, updated_at = ? WHERE id = ?",
        (json.dumps(scan_res["findings"]), _utc_now_iso(), dataset_id),
    )
    await conn.commit()
    return await get_dataset(conn, dataset_id, allow_raw_rows=True)


async def unregister_dataset(
    conn: aiosqlite.Connection,
    *,
    dataset_id: str,
) -> dict[str, Any]:
    """Remove dataset row and project symlinks without deleting external user files on disk."""
    existing = await get_dataset(conn, dataset_id, allow_raw_rows=True)
    linked_pids = [p["project_id"] for p in existing.get("projects", [])]
    kept: list[str] = []
    if linked_pids:
        placeholders = ",".join("?" for _ in linked_pids)
        cur = await conn.execute(
            f"SELECT id, root_path FROM projects WHERE id IN ({placeholders})",
            linked_pids,
        )
        for row in await cur.fetchall():
            project_root = Path(row["root_path"])
            kept.extend(str(project_root / rel) for rel in _unlink_dataset_from_project(project_root, dataset_id))
        await cur.close()
    await conn.execute("DELETE FROM datasets WHERE id = ?", (dataset_id,))
    await conn.commit()
    return {
        "deleted": dataset_id,
        "name": existing["name"],
        "unlinked_project_ids": linked_pids,
        "kept_local_copies": kept,
    }


async def download_open_dataset(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    attestation: AttestationService,
    project_id: str | None,
    name: str,
    url: str,
    filename: str = "",
    privacy_tier: str = "public",
    extract_zip: bool = True,
    max_mb: int = 500,
    allowed_hosts: frozenset[str] | None = None,
    ingested_by: str = "lead-researcher",
) -> dict[str, Any]:
    """Download an allowlisted public open dataset with SSRF, zip-bomb & PHI checks."""
    import re
    import tempfile
    from urllib.parse import unquote, urlsplit

    from openresearchstudio.studio.network_security import (
        DEFAULT_OPEN_DATASET_HOSTS,
        safe_http_stream_to_file,
    )

    if privacy_tier not in VALID_TIERS:
        raise ValueError(f"Invalid privacy_tier: {privacy_tier!r}")
    bounded_bytes = max(1, min(2048, int(max_mb))) * 1024 * 1024
    hosts = allowed_hosts if allowed_hosts is not None else DEFAULT_OPEN_DATASET_HOSTS

    dl_root = (data_dir / "datasets" / ".downloads").resolve()
    dl_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=str(dl_root)) as tmpdir:
        tmp_file = Path(tmpdir) / "download.bin"
        meta = await safe_http_stream_to_file(
            url,
            tmp_file,
            max_bytes=bounded_bytes,
            timeout_s=180.0,
            allowed_hosts=hosts,
            headers={"User-Agent": "OpenResearchStudio/0.14"},
        )
        chosen_name = filename.strip()
        if not chosen_name:
            cd = meta.get("content_disposition") or ""
            m_cd = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";]+)"?', cd, re.IGNORECASE)
            if m_cd:
                chosen_name = Path(unquote(m_cd.group(1))).name
        if not chosen_name:
            url_name = Path(unquote(urlsplit(meta["final_url"]).path)).name
            chosen_name = url_name or "dataset.bin"
        chosen_name = Path(chosen_name).name or "dataset.bin"

        named_path = Path(tmpdir) / chosen_name
        shutil.move(str(tmp_file), str(named_path))

        is_zip = chosen_name.lower().endswith(".zip") or zipfile.is_zipfile(named_path)
        if is_zip and extract_zip:
            # Validate zip-bomb caps and zip-slip before ingesting
            max_files = 5000
            max_uncompressed = 2 * 1024 * 1024 * 1024
            max_ratio = 100.0
            total_uncompressed = 0
            total_compressed = max(1, meta["size_bytes"])
            with zipfile.ZipFile(named_path, "r") as zf:
                infos = zf.infolist()
                if len(infos) > max_files:
                    raise ValueError(f"ZIP exceeds max file count ({len(infos)} > {max_files}).")
                for info in infos:
                    if info.filename.startswith(("/", "\\")) or ".." in Path(info.filename).parts:
                        raise PermissionError(f"Unsafe zip member path (zip-slip blocked): {info.filename!r}")
                    total_uncompressed += int(info.file_size or 0)
                    if total_uncompressed > max_uncompressed:
                        raise ValueError("ZIP uncompressed size exceeds 2 GB safety cap.")
                if (total_uncompressed / total_compressed) > max_ratio and total_uncompressed > 10 * 1024 * 1024:
                    raise ValueError("ZIP compression ratio exceeds 100x zip-bomb safety cap.")

            dataset_id = str(uuid.uuid4())
            dest_dir = (data_dir / "datasets" / dataset_id).resolve()
            dest_dir.mkdir(parents=True, exist_ok=True)
            def _extract_and_scan() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
                with zipfile.ZipFile(named_path, "r") as zf:
                    for info in zf.infolist():
                        if info.is_dir():
                            continue
                        target_out = (dest_dir / info.filename).resolve()
                        if not target_out.is_relative_to(dest_dir):
                            raise PermissionError(f"Unsafe zip path: {info.filename!r}")
                        target_out.parent.mkdir(parents=True, exist_ok=True)
                        with zf.open(info, "r") as src_f, target_out.open("wb") as dst_f:
                            shutil.copyfileobj(src_f, dst_f)
                return _ingest_scan_sync(dest_dir, extract_zip=False)

            hashed, schema, phi_res = await asyncio.to_thread(_extract_and_scan)
            now = _utc_now_iso()
            sig = attestation.sign(
                {
                    "action": "dataset_download",
                    "dataset_id": dataset_id,
                    "sha256_root": hashed["root_hash"],
                    "privacy_tier": privacy_tier,
                    "ingested_by": ingested_by,
                    "source_url": meta["final_url"],
                }
            )
            await conn.execute(
                """
                INSERT INTO datasets (
                    id, name, source_kind, source_ref, storage_mode, local_path,
                    privacy_tier, sha256_root, size_bytes, file_count,
                    schema_json, phi_findings_json, phi_attestation_json, column_tags_json,
                    attestation_sig, ingested_by, created_at, updated_at
                ) VALUES (?, ?, 'open_download', ?, 'managed', ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
                """,
                (
                    dataset_id,
                    name,
                    meta["final_url"],
                    str(dest_dir),
                    privacy_tier,
                    hashed["root_hash"],
                    hashed["bytes_hashed"],
                    hashed["file_count"],
                    json.dumps(schema),
                    json.dumps(phi_res["findings"]),
                    json.dumps(_normalize_phi_attestation({"basis": "public_benchmark"})),
                    sig,
                    ingested_by,
                    now,
                    now,
                ),
            )
            if project_id:
                await attach_dataset_to_project(conn, project_id=project_id, dataset_id=dataset_id)
            await conn.commit()
            ds = await get_dataset(conn, dataset_id, allow_raw_rows=True)
            ds["download_sha256"] = meta["sha256"]
            ds["final_url"] = meta["final_url"]
            return ds

        ds = await ingest_uploaded_dataset(
            conn,
            data_dir=data_dir,
            attestation=attestation,
            project_id=project_id,
            name=name,
            filename=chosen_name,
            temp_file_path=named_path,
            privacy_tier=privacy_tier,
            phi_attestation={"basis": "public_benchmark"},
            ingested_by=ingested_by,
            source_kind="open_download",
            source_ref=meta["final_url"],
        )
        ds["download_sha256"] = meta["sha256"]
        ds["final_url"] = meta["final_url"]
        return ds


def find_tabular_file_for_pilot(local_path: Path) -> Path | None:
    """Locate the first CSV/TSV/DATA/XLSX/JSONL file for bounded pilot feasibility grading."""
    allowed_order = (".csv", ".tsv", ".data", ".jsonl", ".ndjson", ".xlsx", ".json")
    allowed = set(allowed_order)
    if local_path.is_file():
        return local_path if local_path.suffix.lower() in allowed else None
    if local_path.is_dir():
        candidates = [
            p for p in local_path.rglob("*") if p.is_file() and p.suffix.lower() in allowed
        ]
        if not candidates:
            return None
        rank = {ext: idx for idx, ext in enumerate(allowed_order)}
        candidates.sort(key=lambda p: (rank.get(p.suffix.lower(), 99), p.as_posix()))
        return candidates[0]
    return None


async def move_dataset_between_projects(
    conn: aiosqlite.Connection,
    *,
    dataset_id: str,
    from_project_id: str | None,
    to_project_id: str,
) -> dict[str, Any]:
    """Reassign a dataset card across projects without duplicating underlying files."""
    kept: list[str] = []
    if from_project_id and from_project_id != to_project_id:
        cur = await conn.execute("SELECT root_path FROM projects WHERE id = ?", (from_project_id,))
        old_p = await cur.fetchone()
        await cur.close()
        if old_p is not None:
            kept = _unlink_dataset_from_project(Path(old_p["root_path"]), dataset_id)
        await conn.execute(
            "DELETE FROM project_datasets WHERE project_id = ? AND dataset_id = ?",
            (from_project_id, dataset_id),
        )
    await attach_dataset_to_project(conn, project_id=to_project_id, dataset_id=dataset_id)
    return {
        "dataset_id": dataset_id,
        "from_project_id": from_project_id,
        "to_project_id": to_project_id,
        "kept_local_copies": kept,
    }


def _safe_json_loads(raw: Any, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


async def get_dataset(
    conn: aiosqlite.Connection,
    dataset_id: str,
    *,
    allow_raw_rows: bool = False,
    token_clearance: str = "cloud",
) -> dict[str, Any]:
    """Fetch dataset metadata with human PHI governance, column masking & cloud egress blocking."""
    cur = await conn.execute("SELECT * FROM datasets WHERE id = ?", (dataset_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Dataset not found: {dataset_id!r}")
    item = dict(row)
    schema = _safe_json_loads(item.pop("schema_json", None), {})
    raw_findings: list[dict[str, Any]] = _safe_json_loads(item.pop("phi_findings_json", None), [])
    item["phi_attestation"] = _safe_json_loads(item.pop("phi_attestation_json", None), {})
    column_tags: dict[str, str] = _safe_json_loads(item.pop("column_tags_json", None), {})
    item["column_tags"] = column_tags

    cur_rev = await conn.execute(
        "SELECT finding_hash, decision, note, decided_by, decided_at FROM dataset_phi_reviews WHERE dataset_id = ?",
        (dataset_id,),
    )
    reviews_map = {str(r["finding_hash"]): dict(r) for r in await cur_rev.fetchall()}
    await cur_rev.close()

    enriched_findings: list[dict[str, Any]] = []
    unreviewed_high_phi = 0
    for f in raw_findings:
        fhash = str(f.get("finding_hash") or "")
        rev = reviews_map.get(fhash)
        col = f.get("column")
        if rev:
            disp = rev["decision"]
        elif col and column_tags.get(str(col)) == "safe":
            disp = "dismissed_fp"
        else:
            disp = "unreviewed"
        if f.get("severity") == "high" and disp in {"unreviewed", "confirmed_phi"}:
            unreviewed_high_phi += 1
        enriched_findings.append({**f, "disposition": disp, "review": rev})
    item["phi_findings"] = enriched_findings
    item["unreviewed_high_phi_count"] = unreviewed_high_phi

    is_local = allow_raw_rows or token_clearance in LOCAL_CLEARANCES
    if not is_local and (item["privacy_tier"] == "restricted-phi" or unreviewed_high_phi > 0):
        schema = {
            **{k: v for k, v in schema.items() if k != "sample_rows"},
            "format": schema.get("format", "unknown"),
            "columns": schema.get("columns", []),
            "sample_rows": [],
            "phi_egress_blocked": True,
            "code": "PHI_EGRESS_BLOCKED",
            "message": (
                "Raw rows blocked on restricted-phi dataset for non-local/non-BAA MCP token."
                if item["privacy_tier"] == "restricted-phi"
                else "Raw rows temporarily held pending human review of high-severity PHI findings."
            ),
        }
        if item["privacy_tier"] == "restricted-phi":
            item["local_path"] = "[REDACTED: restricted-phi]"
            item["source_ref"] = "[REDACTED: restricted-phi]"
    elif not is_local and column_tags:
        phi_cols = {c for c, t in column_tags.items() if t == "phi"}
        cols = schema.get("columns") or []
        sample_rows = schema.get("sample_rows") or []
        if phi_cols and cols and sample_rows:
            phi_idxs = {i for i, c in enumerate(cols) if c in phi_cols}
            if phi_idxs:
                schema = {
                    **schema,
                    "sample_rows": [
                        ["[MASKED_PHI]" if idx in phi_idxs else val for idx, val in enumerate(r)]
                        for r in sample_rows
                    ],
                }

    item["schema"] = schema
    cur_p = await conn.execute(
        "SELECT project_id, role FROM project_datasets WHERE dataset_id = ?",
        (dataset_id,),
    )
    item["projects"] = [dict(r) for r in await cur_p.fetchall()]
    await cur_p.close()
    return item


async def list_datasets(
    conn: aiosqlite.Connection,
    *,
    project_id: str | None = None,
    allow_raw_rows: bool = False,
    token_clearance: str = "cloud",
) -> list[dict[str, Any]]:
    if project_id:
        cur = await conn.execute(
            """
            SELECT d.id FROM datasets d
            JOIN project_datasets pd ON pd.dataset_id = d.id
            WHERE pd.project_id = ?
            ORDER BY d.updated_at DESC
            """,
            (project_id,),
        )
    else:
        cur = await conn.execute("SELECT id FROM datasets ORDER BY updated_at DESC")
    ids = [r["id"] for r in await cur.fetchall()]
    await cur.close()
    return [
        await get_dataset(conn, did, allow_raw_rows=allow_raw_rows, token_clearance=token_clearance)
        for did in ids
    ]


async def log_collection_batch_qc(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    batch_label: str,
    record_count: int,
    metrics: dict[str, Any],
    anomalies: list[str] | None = None,
    advice_markdown: str = "",
    dataset_id: str | None = None,
) -> dict[str, Any]:
    """Record a daily/batch human data-collection drop and its rolling QC/pilot status."""
    batch_id = str(uuid.uuid4())
    anom = anomalies or []
    qc_status = "fail" if any("critical" in a.lower() or "missing" in a.lower() for a in anom) else ("warn" if anom else "pass")
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO collection_batches (
            id, project_id, dataset_id, batch_label, record_count,
            qc_status, metrics_json, anomalies_json, advice_markdown, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            batch_id,
            project_id,
            dataset_id,
            batch_label,
            record_count,
            qc_status,
            json.dumps(metrics),
            json.dumps(anom),
            advice_markdown,
            now,
        ),
    )
    await conn.commit()
    return {
        "id": batch_id,
        "project_id": project_id,
        "dataset_id": dataset_id,
        "batch_label": batch_label,
        "record_count": record_count,
        "qc_status": qc_status,
        "metrics": metrics,
        "anomalies": anom,
        "advice_markdown": advice_markdown,
        "created_at": now,
    }
