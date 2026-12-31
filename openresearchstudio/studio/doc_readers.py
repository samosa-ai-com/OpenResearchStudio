"""Zero-dependency rich document & visual image readers for remote MCP agents.

Uses host binaries (`pdfinfo`, `pdftotext`, `pdftoppm`) and Python stdlib (`zipfile`,
`xml.etree.ElementTree`, `struct`) so no extra PyPI dependencies are required.
"""

from __future__ import annotations

import re
import shutil
import struct
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif"})
_EXT_TO_FORMAT = {
    ".png": "png",
    ".jpg": "jpeg",
    ".jpeg": "jpeg",
    ".webp": "webp",
    ".gif": "gif",
}


def _xml_local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def get_pdf_page_count(path: Path) -> int | None:
    pdfinfo = shutil.which("pdfinfo")
    if not pdfinfo:
        return None
    try:
        proc = subprocess.run(
            [pdfinfo, str(path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            check=False,
        )
        if proc.returncode != 0:
            return None
        m = re.search(r"^Pages:\s*(\d+)", proc.stdout, re.MULTILINE)
        return int(m.group(1)) if m else None
    except Exception:
        return None


def read_pdf_text(
    path: Path,
    *,
    page_start: int = 1,
    page_end: int | None = None,
    max_pages: int = 20,
    max_bytes: int = 65_536,
) -> dict[str, Any]:
    """Extract layout-preserving text from a PDF page range via `pdftotext`."""
    if not path.is_file():
        raise FileNotFoundError(f"PDF not found: {path.name}")
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        return {
            "extractor": "unavailable",
            "is_binary": True,
            "content": "",
            "truncated": False,
            "total_pages": get_pdf_page_count(path),
            "hint": "pdftotext is not installed on this host.",
        }

    total_pages = get_pdf_page_count(path)
    p_start = max(1, int(page_start or 1))
    cap = max(1, min(50, int(max_pages)))
    if page_end is not None:
        p_end = max(p_start, min(p_start + cap - 1, int(page_end)))
    else:
        p_end = p_start + min(9, cap - 1)
    if total_pages is not None:
        p_start = min(p_start, max(1, total_pages))
        p_end = min(p_end, max(1, total_pages))

    try:
        proc = subprocess.run(
            [pdftotext, "-f", str(p_start), "-l", str(p_end), "-layout", str(path), "-"],
            capture_output=True,
            timeout=20,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {
            "extractor": "pdftotext",
            "is_binary": False,
            "content": "",
            "truncated": True,
            "page_start": p_start,
            "page_end": p_end,
            "total_pages": total_pages,
            "error": "pdftotext timed out after 20s.",
        }

    raw = proc.stdout or b""
    truncated_bytes = len(raw) > max_bytes
    text = raw[:max_bytes].decode("utf-8", errors="replace")
    more_pages = (total_pages is not None and p_end < total_pages)
    if proc.returncode != 0 and not text.strip():
        err = (proc.stderr or b"").decode("utf-8", errors="replace").strip()[:400]
        return {
            "extractor": "pdftotext",
            "is_binary": True,
            "content": "",
            "truncated": False,
            "page_start": p_start,
            "page_end": p_end,
            "total_pages": total_pages,
            "error": err or "pdftotext failed to extract text.",
        }
    return {
        "extractor": "pdftotext",
        "is_binary": False,
        "content": text,
        "page_start": p_start,
        "page_end": p_end,
        "total_pages": total_pages,
        "truncated": bool(truncated_bytes or more_pages),
        "hint": (
            f"Showing pages {p_start}-{p_end}"
            + (f" of {total_pages}" if total_pages else "")
            + ". Pass mode='image' to visually inspect layout/figures/equations."
        ),
    }


def render_pdf_pages_png(
    path: Path,
    *,
    page_start: int = 1,
    page_end: int | None = None,
    max_pages: int = 3,
    dpi: int = 150,
    max_dim: int = 1280,
    max_total_bytes: int = 6 * 1024 * 1024,
) -> tuple[list[tuple[int, bytes]], dict[str, Any]]:
    """Render up to `max_pages` PDF pages to bounded PNG bytes via `pdftoppm`."""
    if not path.is_file():
        raise FileNotFoundError(f"PDF not found: {path.name}")
    pdftoppm = shutil.which("pdftoppm")
    if not pdftoppm:
        raise RuntimeError("pdftoppm is not installed on this host.")

    total_pages = get_pdf_page_count(path)
    p_start = max(1, int(page_start or 1))
    cap = max(1, min(3, int(max_pages)))
    p_end = int(page_end) if page_end is not None else p_start
    p_end = max(p_start, min(p_start + cap - 1, p_end))
    if total_pages is not None:
        p_start = min(p_start, max(1, total_pages))
        p_end = min(p_end, max(1, total_pages))

    bounded_dpi = max(72, min(200, int(dpi)))
    bounded_dim = max(400, min(1600, int(max_dim)))

    pages: list[tuple[int, bytes]] = []
    total_bytes = 0
    truncated = False
    with tempfile.TemporaryDirectory(prefix="ors_pdf_img_") as tmpdir:
        prefix = Path(tmpdir) / "page"
        proc = subprocess.run(
            [
                pdftoppm,
                "-png",
                "-r",
                str(bounded_dpi),
                "-scale-to",
                str(bounded_dim),
                "-f",
                str(p_start),
                "-l",
                str(p_end),
                str(path),
                str(prefix),
            ],
            capture_output=True,
            timeout=30,
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr or b"").decode("utf-8", errors="replace").strip()[:400]
            raise RuntimeError(f"pdftoppm failed: {err or proc.returncode}")

        png_files = sorted(Path(tmpdir).glob("page-*.png"))
        for idx, pf in enumerate(png_files):
            m = re.search(r"page-(\d+)\.png$", pf.name)
            pnum = int(m.group(1)) if m else (p_start + idx)
            data = pf.read_bytes()
            if total_bytes + len(data) > max_total_bytes:
                truncated = True
                break
            pages.append((pnum, data))
            total_bytes += len(data)

    return pages, {
        "renderer": "pdftoppm",
        "dpi": bounded_dpi,
        "max_dim": bounded_dim,
        "page_start": p_start,
        "page_end": p_end,
        "total_pages": total_pages,
        "rendered_pages": [pnum for pnum, _ in pages],
        "total_image_bytes": total_bytes,
        "truncated": bool(truncated or (total_pages is not None and p_end < total_pages)),
    }


def read_docx_text(path: Path, *, max_bytes: int = 65_536) -> dict[str, Any]:
    """Extract paragraphs and tables from a `.docx` file using stdlib `zipfile` + XML."""
    lines: list[str] = []
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if "word/document.xml" not in zf.namelist():
                raise ValueError("Invalid DOCX archive: missing word/document.xml.")
            raw_xml = zf.read("word/document.xml")
    except zipfile.BadZipFile as exc:
        raise ValueError(f"Invalid DOCX file: {exc}") from exc

    root = ET.fromstring(raw_xml)
    body = next((el for el in root.iter() if _xml_local(el.tag) == "body"), root)

    for child in body:
        local = _xml_local(child.tag)
        if local == "p":
            txt = "".join(el.text or "" for el in child.iter() if _xml_local(el.tag) == "t")
            if txt:
                lines.append(txt)
        elif local == "tbl":
            for tr in child:
                if _xml_local(tr.tag) != "tr":
                    continue
                cells: list[str] = []
                for tc in tr:
                    if _xml_local(tc.tag) != "tc":
                        continue
                    ctext = " ".join(
                        "".join(t.text or "" for t in p.iter() if _xml_local(t.tag) == "t").strip()
                        for p in tc
                        if _xml_local(p.tag) == "p"
                    ).strip()
                    cells.append(ctext)
                if any(cells):
                    lines.append("\t".join(cells))

    full_text = "\n".join(lines)
    encoded = full_text.encode("utf-8")
    return {
        "extractor": "docx_xml",
        "is_binary": False,
        "content": encoded[:max_bytes].decode("utf-8", errors="replace"),
        "truncated": len(encoded) > max_bytes,
    }


def _col_letters_to_idx(ref: str) -> int:
    m = re.match(r"^([A-Za-z]+)", ref)
    if not m:
        return 0
    idx = 0
    for ch in m.group(1).upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _load_xlsx_sheets(zf: zipfile.ZipFile) -> tuple[list[tuple[str, str]], list[str]]:
    shared_strings: list[str] = []
    names = set(zf.namelist())
    if "xl/sharedStrings.xml" in names:
        ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
        for si in ss_root:
            if _xml_local(si.tag) != "si":
                continue
            text = "".join(t.text or "" for t in si.iter() if _xml_local(t.tag) == "t")
            shared_strings.append(text)

    rels: dict[str, str] = {}
    if "xl/_rels/workbook.xml.rels" in names:
        rels_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        for rel in rels_root:
            rid = rel.attrib.get("Id", "")
            tgt = rel.attrib.get("Target", "").lstrip("/")
            if rid and tgt:
                if not tgt.startswith("xl/"):
                    tgt = f"xl/{tgt}"
                rels[rid] = tgt

    sheets: list[tuple[str, str]] = []
    if "xl/workbook.xml" in names:
        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        for sh in wb_root.iter():
            if _xml_local(sh.tag) != "sheet":
                continue
            sname = sh.attrib.get("name") or f"Sheet{len(sheets) + 1}"
            rid = ""
            for k, v in sh.attrib.items():
                if _xml_local(k) == "id":
                    rid = v
                    break
            target = rels.get(rid) or f"xl/worksheets/sheet{len(sheets) + 1}.xml"
            if target in names:
                sheets.append((sname, target))

    if not sheets:
        for nm in sorted(names):
            if nm.startswith("xl/worksheets/sheet") and nm.endswith(".xml"):
                sheets.append((Path(nm).stem, nm))
    return sheets, shared_strings


def parse_xlsx_rows(
    path: Path,
    *,
    sheet_name: str | None = None,
    max_rows: int = 200,
) -> dict[str, Any]:
    """Read rows from an `.xlsx` sheet using stdlib `zipfile` + XML."""
    bounded_rows = max(1, min(10_000, int(max_rows)))
    try:
        with zipfile.ZipFile(path, "r") as zf:
            sheets, shared_strings = _load_xlsx_sheets(zf)
            if not sheets:
                return {"sheet_names": [], "active_sheet": None, "rows": [], "truncated": False}
            sheet_names = [s[0] for s in sheets]
            chosen_name, chosen_path = sheets[0]
            if sheet_name:
                target_l = sheet_name.strip().lower()
                for sn, sp in sheets:
                    if sn.lower() == target_l:
                        chosen_name, chosen_path = sn, sp
                        break
            raw_sheet = zf.read(chosen_path)
    except zipfile.BadZipFile as exc:
        raise ValueError(f"Invalid XLSX file: {exc}") from exc

    sroot = ET.fromstring(raw_sheet)
    rows: list[list[str]] = []
    truncated = False
    for row_el in sroot.iter():
        if _xml_local(row_el.tag) != "row":
            continue
        if len(rows) >= bounded_rows:
            truncated = True
            break
        row_map: dict[int, str] = {}
        max_col = -1
        for cell in row_el:
            if _xml_local(cell.tag) != "c":
                continue
            ref = cell.attrib.get("r", "")
            cidx = _col_letters_to_idx(ref) if ref else (max_col + 1)
            ctype = cell.attrib.get("t", "")
            val = ""
            if ctype == "s":
                v_el = next((c for c in cell if _xml_local(c.tag) == "v"), None)
                if v_el is not None and v_el.text is not None and v_el.text.isdigit():
                    s_idx = int(v_el.text)
                    if 0 <= s_idx < len(shared_strings):
                        val = shared_strings[s_idx]
            elif ctype == "inlineStr":
                val = "".join(t.text or "" for t in cell.iter() if _xml_local(t.tag) == "t")
            else:
                v_el = next((c for c in cell if _xml_local(c.tag) == "v"), None)
                val = v_el.text if (v_el is not None and v_el.text is not None) else ""
            row_map[cidx] = val
            if cidx > max_col:
                max_col = cidx
        if max_col >= 0:
            rows.append([row_map.get(i, "") for i in range(max_col + 1)])
        else:
            rows.append([])
    return {
        "sheet_names": sheet_names,
        "active_sheet": chosen_name,
        "rows": rows,
        "truncated": truncated,
    }


def read_xlsx_preview(
    path: Path,
    *,
    sheet_name: str | None = None,
    max_rows: int = 200,
    max_bytes: int = 65_536,
) -> dict[str, Any]:
    parsed = parse_xlsx_rows(path, sheet_name=sheet_name, max_rows=max_rows)
    lines = ["\t".join(str(c).replace("\n", " ") for c in r) for r in parsed["rows"]]
    text = "\n".join(lines)
    encoded = text.encode("utf-8")
    return {
        "extractor": "xlsx_xml",
        "is_binary": False,
        "sheet_names": parsed["sheet_names"],
        "active_sheet": parsed["active_sheet"],
        "row_count_returned": len(parsed["rows"]),
        "content": encoded[:max_bytes].decode("utf-8", errors="replace"),
        "truncated": bool(parsed["truncated"] or len(encoded) > max_bytes),
    }


def read_zip_member_text(
    path: Path,
    member: str,
    *,
    max_bytes: int = 65_536,
) -> dict[str, Any]:
    """Read a bounded text member from a `.zip` archive safely (no zip-slip)."""
    norm = member.replace("\\", "/").lstrip("/")
    if not norm or ".." in norm.split("/"):
        raise PermissionError(f"Unsafe zip member path: {member!r}")
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if norm not in zf.namelist():
                raise FileNotFoundError(f"Zip member not found: {norm!r}")
            info = zf.getinfo(norm)
            if info.is_dir():
                raise IsADirectoryError(f"Zip member is a directory: {norm!r}")
            with zf.open(info, "r") as fh:
                raw = fh.read(max_bytes + 1)
    except zipfile.BadZipFile as exc:
        raise ValueError(f"Invalid ZIP file: {exc}") from exc

    is_bin = b"\x00" in raw[:4096]
    truncated = len(raw) > max_bytes or info.file_size > max_bytes
    if is_bin:
        return {
            "extractor": "zip_member",
            "zip_member": norm,
            "is_binary": True,
            "size": info.file_size,
            "content": "",
            "truncated": truncated,
        }
    return {
        "extractor": "zip_member",
        "zip_member": norm,
        "is_binary": False,
        "size": info.file_size,
        "content": raw[:max_bytes].decode("utf-8", errors="replace"),
        "truncated": truncated,
    }


def _parse_image_dimensions(raw: bytes, fmt: str) -> tuple[int | None, int | None]:
    try:
        if fmt == "png" and len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = struct.unpack(">II", raw[16:24])
            return int(w), int(h)
        if fmt == "gif" and len(raw) >= 10 and raw[:6] in {b"GIF87a", b"GIF89a"}:
            w, h = struct.unpack("<HH", raw[6:10])
            return int(w), int(h)
        if fmt == "jpeg" and raw[:2] == b"\xff\xd8":
            i = 2
            while i + 9 < len(raw):
                if raw[i] != 0xFF:
                    break
                marker = raw[i + 1]
                if marker in {0xC0, 0xC1, 0xC2}:
                    h, w = struct.unpack(">HH", raw[i + 5 : i + 9])
                    return int(w), int(h)
                if marker in {0xD8, 0xD9} or (0xD0 <= marker <= 0xD7):
                    i += 2
                    continue
                seg_len = struct.unpack(">H", raw[i + 2 : i + 4])[0]
                if seg_len < 2:
                    break
                i += 2 + seg_len
    except Exception:
        pass
    return None, None


def read_image_bytes(
    path: Path,
    *,
    max_bytes: int = 4 * 1024 * 1024,
) -> tuple[bytes, str, dict[str, Any]]:
    """Read bounded image bytes and extract best-effort format and dimensions."""
    ext = path.suffix.lower()
    fmt = _EXT_TO_FORMAT.get(ext)
    if fmt is None:
        raise ValueError(f"Unsupported image format: {ext!r}")
    st = path.stat()
    if st.st_size > max_bytes:
        raise ValueError(f"Image exceeds max inline size ({st.st_size} > {max_bytes} bytes).")
    raw = path.read_bytes()
    w, h = _parse_image_dimensions(raw, fmt)
    return raw, fmt, {
        "format": fmt,
        "width": w,
        "height": h,
        "size_bytes": len(raw),
    }
