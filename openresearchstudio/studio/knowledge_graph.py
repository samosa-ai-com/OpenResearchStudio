"""Project Knowledge Graph builder connecting workspace files, gates, papers, datasets, runs, and memory."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import aiosqlite

from openresearchstudio.studio.projects import list_project_files

_TEXT_EXTS = frozenset({".md", ".tex", ".txt", ".yaml", ".yml", ".json", ".py", ".r"})
_MAX_SCAN_BYTES = 150 * 1024
_MAX_SCAN_FILES = 120
_MAX_FILE_NODES = 160
_MAX_PAPER_NODES = 32
_MAX_RUN_NODES = 15
_MAX_LAB_MEMORIES = 12

_MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)#\s]+)")
_LATEX_REF_RE = re.compile(r"\\(?:input|include|includegraphics(?:\[[^\]]*\])?)\{([^}]+)\}")
_INLINE_PATH_RE = re.compile(
    r"(?:`|\b)((?:notes|protocol|briefs|analysis|figures|manuscript|results|literature|data|submission|logs)/[A-Za-z0-9._/\-]+\.[A-Za-z0-9]{1,8})(?:`|\b)"
)


def _safe_json_loads(raw: Any, default: Any) -> Any:
    if isinstance(raw, (list, dict)):
        return raw
    if not isinstance(raw, str) or not raw.strip():
        return default
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return default


def _normalize_rel_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/")
    cleaned = re.sub(r"^\./+", "", cleaned)
    return cleaned.strip("/")


def _resolve_target_file(
    raw_ref: str,
    *,
    source_rel: str,
    known_files: set[str],
    lower_map: dict[str, str],
) -> str | None:
    ref = _normalize_rel_path(raw_ref.split("#", 1)[0].split("?", 1)[0])
    if not ref or ref.startswith(("http://", "https://", "mailto:", "file://")):
        return None
    if ref in known_files:
        return ref
    if ref.lower() in lower_map:
        return lower_map[ref.lower()]

    # Resolve relative to source file directory
    source_dir = Path(source_rel).parent
    if str(source_dir) != ".":
        parts: list[str] = list(source_dir.parts)
        for seg in ref.split("/"):
            if seg == "..":
                if parts:
                    parts.pop()
            elif seg and seg != ".":
                parts.append(seg)
        candidate = "/".join(parts)
        if candidate in known_files:
            return candidate
        if candidate.lower() in lower_map:
            return lower_map[candidate.lower()]

    # LaTeX \input / \includegraphics often omits extension
    for ext in (".tex", ".md", ".pdf", ".png", ".svg"):
        if (ref + ext) in known_files:
            return ref + ext
        if (ref + ext).lower() in lower_map:
            return lower_map[(ref + ext).lower()]
    return None


def _humanize_gate(gate_key: str) -> str:
    parts = gate_key.split("_")
    if len(parts) >= 2 and parts[0] == "gate" and parts[1].isdigit():
        rest = " ".join(p.capitalize() for p in parts[2:])
        return f"Gate {parts[1]}: {rest}" if rest else f"Gate {parts[1]}"
    return gate_key.replace("_", " ").title()


async def build_project_knowledge_graph(
    db: aiosqlite.Connection,
    project: dict[str, Any],
) -> dict[str, Any]:
    """Construct a rich multi-entity knowledge graph for a single research project."""
    project_id = str(project["id"])
    slug = str(project["slug"])
    root = Path(str(project["root_path"]))
    encoded_slug = quote(slug, safe="")

    nodes: list[dict[str, Any]] = []
    node_ids: set[str] = set()
    edges: list[dict[str, Any]] = []
    edge_keys: set[tuple[str, str, str]] = set()

    def add_node(
        node_id: str,
        *,
        kind: str,
        label: str,
        subtitle: str = "",
        group: str = "",
        href: str = "",
        meta: dict[str, Any] | None = None,
    ) -> None:
        if node_id in node_ids:
            return
        node_ids.add(node_id)
        nodes.append(
            {
                "id": node_id,
                "kind": kind,
                "label": label,
                "subtitle": subtitle,
                "group": group or kind,
                "href": href,
                "meta": meta or {},
            }
        )

    def add_edge(source: str, target: str, relation: str, weight: float = 1.0) -> None:
        if source == target or source not in node_ids or target not in node_ids:
            return
        key = (source, target, relation)
        rev_key = (target, source, relation)
        if key in edge_keys or (relation == "shared_tag" and rev_key in edge_keys):
            return
        edge_keys.add(key)
        edges.append(
            {
                "id": f"{source}->{target}:{relation}",
                "source": source,
                "target": target,
                "relation": relation,
                "weight": weight,
            }
        )

    # 1. Open comment counts per file
    open_comments_by_path: dict[str, int] = {}
    c_cur = await db.execute(
        """
        SELECT artifact_path, COUNT(*) AS cnt
        FROM comments
        WHERE project_id = ? AND status = 'open'
        GROUP BY artifact_path
        """,
        (project_id,),
    )
    for row in await c_cur.fetchall():
        open_comments_by_path[_normalize_rel_path(str(row["artifact_path"]))] = int(row["cnt"])

    # 2. Workspace files (capped at _MAX_FILE_NODES)
    file_entries: list[dict[str, Any]] = []
    if root.exists():
        raw_files = list_project_files(root, include_dirs=False, limit=1200)
        # Prioritize non-literature PDFs & key folders so briefs/protocol/manuscript/notes always appear
        def _file_priority(entry: dict[str, Any]) -> tuple[int, str]:
            rel = _normalize_rel_path(str(entry.get("path") or ""))
            top = rel.split("/", 1)[0] if "/" in rel else ""
            if top in {"briefs", "protocol", "notes", "manuscript"}:
                return (0, rel)
            if top in {"results", "figures", "analysis"}:
                return (1, rel)
            if top in {"data", "submission"}:
                return (2, rel)
            if top == "literature" and rel.endswith(".pdf"):
                return (4, rel)
            return (3, rel)

        file_entries = sorted(raw_files, key=_file_priority)[:_MAX_FILE_NODES]

    known_files: set[str] = set()
    symlink_files: set[str] = set()
    lower_file_map: dict[str, str] = {}
    for entry in file_entries:
        rel = _normalize_rel_path(str(entry.get("path") or ""))
        if not rel:
            continue
        known_files.add(rel)
        if entry.get("is_symlink"):
            symlink_files.add(rel)
        lower_file_map[rel.lower()] = rel
        top_group = rel.split("/", 1)[0] if "/" in rel else "root"
        name = Path(rel).name
        add_node(
            f"file:{rel}",
            kind="file",
            label=name,
            subtitle=rel,
            group=top_group,
            href=f"/projects/{encoded_slug}/files?path={quote(rel, safe='')}",
            meta={
                "path": rel,
                "folder": top_group,
                "size_bytes": int(entry.get("size") or entry.get("size_bytes") or 0),
                "open_comments": open_comments_by_path.get(rel, 0),
            },
        )

    # 3. Gates
    gates_cur = await db.execute(
        """
        SELECT gate_key, status, brief_path, required_artifacts, summary
        FROM gates
        WHERE project_id = ?
        ORDER BY gate_key ASC
        """,
        (project_id,),
    )
    gate_rows = [dict(r) for r in await gates_cur.fetchall()]
    for g in gate_rows:
        gkey = str(g["gate_key"])
        add_node(
            f"gate:{gkey}",
            kind="gate",
            label=_humanize_gate(gkey),
            subtitle=str(g.get("status") or "locked"),
            group="gates",
            href=f"/projects/{encoded_slug}/pipeline?gate={quote(gkey, safe='')}",
            meta={
                "gate_key": gkey,
                "status": str(g.get("status") or "locked"),
                "summary": str(g.get("summary") or ""),
            },
        )

    # 4. Datasets
    ds_cur = await db.execute(
        """
        SELECT d.id, d.name, d.privacy_tier, d.source_kind, pd.role
        FROM project_datasets pd
        JOIN datasets d ON d.id = pd.dataset_id
        WHERE pd.project_id = ?
        ORDER BY pd.attached_at DESC
        """,
        (project_id,),
    )
    ds_rows = [dict(r) for r in await ds_cur.fetchall()]
    for d in ds_rows:
        did = str(d["id"])
        add_node(
            f"dataset:{did}",
            kind="dataset",
            label=str(d["name"]),
            subtitle=f"{d['role']} · {d['privacy_tier']}",
            group="datasets",
            href=f"/projects/{encoded_slug}/data",
            meta={
                "role": str(d["role"]),
                "privacy_tier": str(d["privacy_tier"]),
                "source_kind": str(d["source_kind"]),
            },
        )

    # 5. Memories (project-scoped non-archived + up to 12 active lab-wide)
    mem_cur = await db.execute(
        """
        SELECT id, scope, category, title, lesson, applies_when, tags_json, status
        FROM memory_entries
        WHERE (project_id = ? AND status != 'archived')
           OR (scope = 'lab' AND status = 'active')
        ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END, updated_at DESC
        """,
        (project_id, project_id),
    )
    all_mem_rows = [dict(r) for r in await mem_cur.fetchall()]
    mem_rows: list[dict[str, Any]] = []
    lab_count = 0
    for m in all_mem_rows:
        if m["scope"] == "lab":
            if lab_count >= _MAX_LAB_MEMORIES:
                continue
            lab_count += 1
        mem_rows.append(m)
        mid = str(m["id"])
        tags = [str(t).strip().lower() for t in _safe_json_loads(m.get("tags_json"), []) if str(t).strip()]
        m["parsed_tags"] = tags
        add_node(
            f"memory:{mid}",
            kind="memory",
            label=str(m["title"]),
            subtitle=f"{m['scope']} · {m['category'].replace('_', ' ')}",
            group="memory",
            href=f"/projects/{encoded_slug}/memory",
            meta={
                "scope": str(m["scope"]),
                "category": str(m["category"]),
                "status": str(m["status"]),
                "tags": tags,
            },
        )

    # 6. Top Linked Papers
    papers_cur = await db.execute(
        """
        SELECT
            p.id, p.title, p.year, p.venue, p.doi,
            pp.purpose, pp.citation_key, pp.symlink_path
        FROM project_papers pp
        JOIN papers p ON p.id = pp.paper_id
        WHERE pp.project_id = ?
        ORDER BY
            CASE pp.purpose
                WHEN 'core-cited' THEN 0
                WHEN 'protocol-advisory' THEN 1
                WHEN 'background' THEN 2
                ELSE 3
            END,
            CASE WHEN pp.symlink_path IS NOT NULL AND pp.symlink_path != '' THEN 0 ELSE 1 END,
            COALESCE(p.year, 0) DESC
        LIMIT ?
        """,
        (project_id, _MAX_PAPER_NODES),
    )
    paper_rows = [dict(r) for r in await papers_cur.fetchall()]
    citekey_to_paper_nid: dict[str, str] = {}
    for p in paper_rows:
        pid = str(p["id"])
        nid = f"paper:{pid}"
        ck = str(p.get("citation_key") or "").strip()
        if ck:
            citekey_to_paper_nid[ck] = nid
        add_node(
            nid,
            kind="paper",
            label=str(p["title"]),
            subtitle=f"{p.get('year') or 'n.d.'} · {p['purpose']}",
            group="papers",
            href=f"/projects/{encoded_slug}/literature",
            meta={
                "year": p.get("year"),
                "purpose": str(p["purpose"]),
                "venue": str(p.get("venue") or ""),
                "doi": p.get("doi"),
                "citation_key": ck or None,
                "symlink_path": p.get("symlink_path"),
            },
        )

    # 7. Recent Analysis Runs
    runs_cur = await db.execute(
        """
        SELECT id, run_label, script_path, output_dir, status
        FROM analysis_runs
        WHERE project_id = ?
        ORDER BY created_at DESC
        LIMIT ?
        """,
        (project_id, _MAX_RUN_NODES),
    )
    run_rows = [dict(r) for r in await runs_cur.fetchall()]
    for r in run_rows:
        rid = str(r["id"])
        add_node(
            f"run:{rid}",
            kind="run",
            label=str(r["run_label"]),
            subtitle=str(r.get("status") or "completed"),
            group="runs",
            href=f"/projects/{encoded_slug}/pipeline",
            meta={
                "status": str(r.get("status") or "completed"),
                "script_path": str(r.get("script_path") or ""),
                "output_dir": str(r.get("output_dir") or ""),
            },
        )

    # 8. Figures metadata
    fig_cur = await db.execute(
        """
        SELECT rel_path, source_script, source_data
        FROM figures
        WHERE project_id = ?
        """,
        (project_id,),
    )
    fig_rows = [dict(r) for r in await fig_cur.fetchall()]

    # --- Build semantic edges ---
    # A. Gate -> brief_path & required_artifacts
    for g in gate_rows:
        gnid = f"gate:{g['gate_key']}"
        brief = _normalize_rel_path(str(g.get("brief_path") or ""))
        if brief:
            target = _resolve_target_file(
                brief, source_rel="", known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(gnid, f"file:{target}", "verifies", 1.5)
        req_artifacts = _safe_json_loads(g.get("required_artifacts"), [])
        if isinstance(req_artifacts, list):
            for art in req_artifacts:
                art_clean = _normalize_rel_path(str(art))
                if not art_clean:
                    continue
                if art_clean in known_files:
                    add_edge(gnid, f"file:{art_clean}", "verifies", 1.2)
                else:
                    # Match prefix (e.g. "protocol/" or "results/table")
                    matched = [f for f in known_files if f.startswith(art_clean)][:3]
                    for mf in matched:
                        add_edge(gnid, f"file:{mf}", "verifies", 0.9)

    # B. Paper -> local symlink PDF file
    for p in paper_rows:
        sym = _normalize_rel_path(str(p.get("symlink_path") or ""))
        if sym:
            target = _resolve_target_file(
                sym, source_rel="", known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(f"paper:{p['id']}", f"file:{target}", "cites", 1.1)

    # C. Figures -> source_script & datasets
    for fig in fig_rows:
        f_rel = _normalize_rel_path(str(fig.get("rel_path") or ""))
        src_script = _normalize_rel_path(str(fig.get("source_script") or ""))
        if f_rel and src_script:
            add_edge(f"file:{src_script}", f"file:{f_rel}", "produces", 1.2)
        src_data = _safe_json_loads(fig.get("source_data"), [])
        if f_rel and isinstance(src_data, list):
            for sd in src_data:
                sd_low = str(sd).lower()
                for d in ds_rows:
                    if str(d["id"]).lower() in sd_low or str(d["name"]).lower() in sd_low:
                        add_edge(f"dataset:{d['id']}", f"file:{f_rel}", "uses_data", 1.1)

    # D. Dataset -> matching data/ files
    for d in ds_rows:
        d_tokens = [tok for tok in re.split(r"[^a-z0-9]+", str(d["name"]).lower()) if len(tok) >= 4]
        if not d_tokens:
            continue
        for rel in known_files:
            if not rel.startswith("data/"):
                continue
            rel_low = rel.lower()
            if any(tok in rel_low for tok in d_tokens[:3]):
                add_edge(f"dataset:{d['id']}", f"file:{rel}", "uses_data", 0.9)

    # E. Analysis Runs -> script_path & output_dir files
    for r in run_rows:
        rnid = f"run:{r['id']}"
        script = _normalize_rel_path(str(r.get("script_path") or ""))
        if script:
            target = _resolve_target_file(
                script, source_rel="", known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(f"file:{target}", rnid, "produces", 1.2)
        out_dir = _normalize_rel_path(str(r.get("output_dir") or ""))
        if out_dir:
            for rel in sorted(known_files):
                if rel.startswith(out_dir):
                    add_edge(rnid, f"file:{rel}", "produces", 0.9)

    # F. File text scan: markdown links, inline project paths, LaTeX refs, citation keys
    scanned = 0
    root_resolved = root.resolve() if root.exists() else root
    for rel in sorted(known_files):
        if scanned >= _MAX_SCAN_FILES:
            break
        if rel in symlink_files or rel.startswith("data/"):
            continue
        suffix = Path(rel).suffix.lower()
        if suffix not in _TEXT_EXTS:
            continue
        abs_path = root / rel
        try:
            if abs_path.is_symlink() or not abs_path.resolve().is_relative_to(root_resolved):
                continue
            st = abs_path.stat()
            if st.st_size == 0 or st.st_size > _MAX_SCAN_BYTES:
                continue
            text = abs_path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        scanned += 1
        src_nid = f"file:{rel}"

        for match in _MD_LINK_RE.findall(text):
            target = _resolve_target_file(
                match, source_rel=rel, known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(src_nid, f"file:{target}", "links_to", 1.0)

        for match in _LATEX_REF_RE.findall(text):
            target = _resolve_target_file(
                match, source_rel=rel, known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(src_nid, f"file:{target}", "links_to", 1.0)

        for match in _INLINE_PATH_RE.findall(text):
            target = _resolve_target_file(
                match, source_rel=rel, known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(src_nid, f"file:{target}", "links_to", 0.85)

        if citekey_to_paper_nid and (rel.startswith(("manuscript/", "notes/", "protocol/", "briefs/"))):
            for ck, pnid in citekey_to_paper_nid.items():
                if ck in text:
                    add_edge(src_nid, pnid, "cites", 0.9)

    # G. Memory -> referenced project files & shared_tag edges between memories
    tag_to_mems: dict[str, list[str]] = {}
    for m in mem_rows:
        mnid = f"memory:{m['id']}"
        blob = f"{m.get('title', '')}\n{m.get('lesson', '')}\n{m.get('applies_when', '')}"
        for match in _INLINE_PATH_RE.findall(blob):
            target = _resolve_target_file(
                match, source_rel="", known_files=known_files, lower_map=lower_file_map
            )
            if target:
                add_edge(mnid, f"file:{target}", "informs", 1.0)
        for tag in m.get("parsed_tags", []):
            tag_to_mems.setdefault(tag, []).append(mnid)

    for _tag, mids in tag_to_mems.items():
        if 2 <= len(mids) <= 10:
            for i in range(len(mids)):
                for j in range(i + 1, len(mids)):
                    add_edge(mids[i], mids[j], "shared_tag", 0.6)

    kind_counts: dict[str, int] = {}
    for n in nodes:
        k = str(n["kind"])
        kind_counts[k] = kind_counts.get(k, 0) + 1

    return {
        "project": {
            "id": project_id,
            "slug": slug,
            "name": str(project["name"]),
        },
        "nodes": nodes,
        "edges": edges,
        "stats": {
            "node_count": len(nodes),
            "edge_count": len(edges),
            "by_kind": kind_counts,
        },
    }
