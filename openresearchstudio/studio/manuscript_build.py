"""Manuscript compilation helpers: LaTeX -> PDF and Markdown/LaTeX -> DOCX (pandoc)."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from openresearchstudio.studio.path_security import resolve_within_root
from openresearchstudio.supervisor.env_sanitizer import sanitize_child_env

_TEX_INCLUDE_RE = re.compile(
    r"\\(?:input|include|verbatiminput|lstinputlisting)(?:\[[^\]]*\])?\{([^}]+)\}",
    re.IGNORECASE,
)
_LOCAL_ESCAPE_RE = re.compile(
    r"(?:file://|\]\(\s*(?:/|\.\.)|src\s*=\s*['\"](?:/|\.\.))",
    re.IGNORECASE,
)


def _assert_safe_manuscript_source(src: Path, project_root: Path) -> None:
    """Block absolute, traversal, or outside-project file includes inside manuscript sources."""
    text = src.read_text(encoding="utf-8", errors="ignore")
    root_res = project_root.resolve()
    for m in _TEX_INCLUDE_RE.finditer(text):
        raw_arg = m.group(1).strip()
        norm_arg = raw_arg.replace("\\", "/")
        if (
            not norm_arg
            or norm_arg.startswith("/")
            or re.match(r"^[A-Za-z]:/", norm_arg)
            or ".." in norm_arg.split("/")
        ):
            raise PermissionError(f"Blocked unsafe manuscript include path: {raw_arg!r}")
        cand = (src.parent / norm_arg).resolve()
        if not cand.is_relative_to(root_res):
            raise PermissionError(f"Manuscript include escapes project root: {raw_arg!r}")
    if _LOCAL_ESCAPE_RE.search(text):
        raise PermissionError(
            "Blocked unsafe local absolute/traversal link (file://, absolute path, or ..) in manuscript source."
        )


def _safe_build_env() -> dict[str, str]:
    """Curate a minimal secret-free environment enforcing TeX openin_any=p / openout_any=p."""
    env = sanitize_child_env(upstream_env={"openin_any": "p", "openout_any": "p"})
    return env


def compile_latex_to_pdf(
    project_root: Path,
    *,
    tex_rel_path: str = "manuscript/main.tex",
    timeout_s: int = 60,
) -> dict[str, Any]:
    """Compile a LaTeX manuscript file inside `manuscript/` to PDF via `latexmk` or `pdflatex`."""
    root = project_root.resolve()
    norm = tex_rel_path.replace("\\", "/").lstrip("/")
    if not norm.startswith("manuscript/"):
        raise PermissionError("LaTeX source must reside inside manuscript/.")
    tex_path = resolve_within_root(root, norm)
    if not tex_path.is_file():
        raise FileNotFoundError(f"LaTeX file not found: {norm}")

    out_dir = tex_path.parent
    latexmk = shutil.which("latexmk")
    pdflatex = shutil.which("pdflatex")
    bibtex = shutil.which("bibtex")
    if not latexmk and not pdflatex:
        raise RuntimeError("Neither `latexmk` nor `pdflatex` is installed on this host.")

    logs: list[str] = []
    compiler_used = "latexmk" if latexmk else "pdflatex"
    safe_env = _safe_build_env()
    try:
        if latexmk:
            proc = subprocess.run(
                [latexmk, "-pdf", "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", tex_path.name],
                cwd=str(out_dir),
                env=safe_env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_s,
                check=False,
            )
            logs.append((proc.stdout or "") + "\n" + (proc.stderr or ""))
            ok = proc.returncode == 0
        else:
            assert pdflatex is not None
            proc = subprocess.run(
                [pdflatex, "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", tex_path.name],
                cwd=str(out_dir),
                env=safe_env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_s,
                check=False,
            )
            logs.append((proc.stdout or "") + "\n" + (proc.stderr or ""))
            ok = proc.returncode == 0
            if ok and bibtex and (out_dir / f"{tex_path.stem}.aux").exists():
                if any(out_dir.glob("*.bib")):
                    bp = subprocess.run([bibtex, tex_path.stem], cwd=str(out_dir), env=safe_env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, check=False)
                    logs.append((bp.stdout or "") + "\n" + (bp.stderr or ""))
                for _ in range(2):
                    p2 = subprocess.run(
                        [pdflatex, "-no-shell-escape", "-interaction=nonstopmode", tex_path.name],
                        cwd=str(out_dir),
                        env=safe_env,
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        timeout=timeout_s,
                        check=False,
                    )
                    logs.append((p2.stdout or "") + "\n" + (p2.stderr or ""))
                    ok = p2.returncode == 0
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "compiler": compiler_used,
            "pdf_rel_path": None,
            "log_excerpt": f"{compiler_used} timed out after {timeout_s}s.",
            "warnings": ["Compilation timed out."],
        }

    pdf_path = out_dir / f"{tex_path.stem}.pdf"
    combined_log = "\n".join(logs)
    warnings = [
        ln.strip()
        for ln in combined_log.splitlines()
        if "Warning:" in ln or "Undefined control sequence" in ln or "! " in ln[:2]
    ][:20]
    rel_pdf = pdf_path.relative_to(root).as_posix() if pdf_path.is_file() else None
    return {
        "ok": bool(ok and rel_pdf),
        "compiler": compiler_used,
        "pdf_rel_path": rel_pdf,
        "log_excerpt": combined_log[-3000:],
        "warnings": warnings,
    }


def export_manuscript_docx(
    project_root: Path,
    *,
    source_rel_path: str = "manuscript/main.tex",
    bib_rel_path: str | None = None,
    timeout_s: int = 60,
) -> dict[str, Any]:
    """Export a `.tex` or `.md` manuscript to Word `.docx` using `pandoc`."""
    root = project_root.resolve()
    norm = source_rel_path.replace("\\", "/").lstrip("/")
    if not norm.startswith("manuscript/"):
        raise PermissionError("Manuscript source must reside inside manuscript/.")
    src = resolve_within_root(root, norm)
    if not src.is_file():
        raise FileNotFoundError(f"Source file not found: {norm}")
    _assert_safe_manuscript_source(src, root)

    pandoc = shutil.which("pandoc")
    if not pandoc:
        raise RuntimeError("`pandoc` is not installed on this host.")

    out_docx = src.with_suffix(".docx")
    res_paths = [".", str(root / "figures")]

    bib_path: Path | None = None
    if bib_rel_path:
        bp = resolve_within_root(root, bib_rel_path.replace("\\", "/").lstrip("/"))
        if bp.is_file():
            bib_path = bp
    elif (src.parent / "references.bib").is_file():
        bib_path = src.parent / "references.bib"

    bib_arg: str | None = None
    if bib_path is not None:
        if bib_path.parent.resolve() == src.parent.resolve():
            bib_arg = bib_path.name
        else:
            parent_str = str(bib_path.parent.resolve())
            if parent_str not in res_paths:
                res_paths.append(parent_str)
            try:
                bib_arg = str(bib_path.resolve().relative_to(src.parent.resolve()))
            except ValueError:
                bib_arg = bib_path.name

    cmd = [pandoc, src.name, "-o", out_docx.name, "--sandbox", "--resource-path", ":".join(res_paths)]
    if bib_arg is not None:
        cmd.extend(["--citeproc", f"--bibliography={bib_arg}"])

    safe_env = _safe_build_env()
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(src.parent),
            env=safe_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_s,
            check=False,
        )
        # Debian/Ubuntu pandoc 3.7.x un-embedded data files fail under `--sandbox` for DOCX XML lookup.
        if proc.returncode != 0 and "Could not find data file" in (proc.stderr or ""):
            fallback_cmd = [arg for arg in cmd if arg != "--sandbox"]
            proc = subprocess.run(
                fallback_cmd,
                cwd=str(src.parent),
                env=safe_env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_s,
                check=False,
            )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "docx_rel_path": None,
            "log_excerpt": f"pandoc timed out after {timeout_s}s.",
        }

    ok = proc.returncode == 0 and out_docx.is_file()
    return {
        "ok": ok,
        "docx_rel_path": out_docx.relative_to(root).as_posix() if ok else None,
        "log_excerpt": ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()[-3000:],
    }
