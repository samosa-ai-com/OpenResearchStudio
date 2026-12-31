"""Comprehensive isolated-DB tests for v0.14 Remote-Agent MCP Over Tailscale.

Strictly uses `tmp_path` SQLite databases and workspaces — NEVER touches production `state.db`.
"""

from __future__ import annotations

import json
import socket
import struct
import zipfile
import zlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
import pytest
from fastmcp.exceptions import ToolError

from openresearchstudio.app import _snapshot_provider_from_supervisor, create_gateway_app
from openresearchstudio.auth.tokens import issue_client_token
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.repositories import (
    AgentRepository,
    ClientTokenRepository,
    ClientType,
    MachineRepository,
)
from openresearchstudio.engine.auth_middleware import UpstreamPhiGuardMiddleware
from openresearchstudio.engine.transports import UpstreamSpec
from openresearchstudio.http.security import detect_lan_hosts
from openresearchstudio.studio.manuscript_build import (
    compile_latex_to_pdf,
    export_manuscript_docx,
)
from openresearchstudio.studio.network_security import (
    UnsafeUrlError,
    safe_http_get_bytes,
    validate_public_url,
)
from openresearchstudio.studio.projects import commit_project_change


def _make_minimal_png(width: int = 8, height: int = 8) -> bytes:
    """Create a valid minimal RGB PNG using stdlib only."""
    def _chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw_rows = b"".join(b"\x00" + b"\x40\x80\xc0" * width for _ in range(height))
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw_rows)) + _chunk(b"IEND", b"")


def _make_minimal_docx(path: Path, text: str) -> None:
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", xml)


def _make_minimal_xlsx(path: Path) -> None:
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="Cohort" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        zf.writestr(
            "xl/sharedStrings.xml",
            '<?xml version="1.0"?><sst><si><t>subject_id</t></si><si><t>score</t></si><si><t>S01</t></si></sst>',
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<?xml version="1.0"?><worksheet><sheetData>'
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>0.91</v></c></row>'
            "</sheetData></worksheet>",
        )


def _extract_jsonrpc(raw_text: str) -> dict:
    text = raw_text.strip()
    if text.startswith("{"):
        return json.loads(text)
    for line in text.splitlines():
        if line.startswith("data:"):
            payload = line[5:].strip()
            if payload:
                return json.loads(payload)
    raise AssertionError(f"Could not parse JSON-RPC response: {raw_text[:400]}")


async def _mcp_init(ac: httpx.AsyncClient, path: str, token: str) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
    }
    resp = await ac.post(
        path,
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "v14-test", "version": "1.0"},
            },
        },
    )
    assert resp.status_code == 200, f"init failed {resp.status_code}: {resp.text}"
    sid = resp.headers.get("mcp-session-id")
    if sid:
        headers["mcp-session-id"] = sid
    return headers


async def _mcp_call(
    ac: httpx.AsyncClient,
    path: str,
    headers: dict[str, str],
    name: str,
    arguments: dict,
    req_id: int = 2,
) -> dict:
    resp = await ac.post(
        path,
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )
    assert resp.status_code == 200, f"call {name} failed {resp.status_code}: {resp.text}"
    return _extract_jsonrpc(resp.text)


def _tool_json(rpc_payload: dict) -> dict:
    result = rpc_payload.get("result") or {}
    if result.get("structuredContent"):
        return dict(result["structuredContent"])
    for block in result.get("content") or []:
        if block.get("type") == "text":
            return json.loads(block["text"])
    raise AssertionError(f"No JSON content in RPC payload: {rpc_payload}")


# ---------------------------------------------------------------------------
# Wave 0 unit tests: SSRF, Tailscale host detection, health snapshots, LaTeX
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_wave0_ssrf_and_redirect_blocking() -> None:
    for bad in (
        "http://127.0.0.1:8790/api/v1/studio/projects",
        "http://10.0.0.5/secret",
        "http://169.254.169.254/latest/meta-data/",
        "http://100.64.0.10:8790/mcp",
        "http://[::1]:8080/",
        "http://localhost/admin",
        "file:///etc/passwd",
        "https://user:pass@zenodo.org/record/1",
    ):
        with pytest.raises(UnsafeUrlError):
            validate_public_url(bad)

    # Disallowed host under allowlist
    with pytest.raises(UnsafeUrlError):
        validate_public_url("https://evil.example/data.csv", allowed_hosts=frozenset({"zenodo.org"}))

    # Redirect from public IP -> 127.0.0.1 must be blocked on hop 2
    def _fake_getaddrinfo(host: str, port: int, type: int = 0):  # noqa: A002
        if host == "public.example":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    redirect_resp = httpx.Response(302, headers={"location": "http://127.0.0.1:8790/secret"})
    with (
        patch("openresearchstudio.studio.network_security.socket.getaddrinfo", side_effect=_fake_getaddrinfo),
        patch.object(httpx.AsyncClient, "stream") as mock_stream,
    ):
        mock_stream.return_value.__aenter__.return_value = redirect_resp
        mock_stream.return_value.__aexit__.return_value = False
        with pytest.raises(UnsafeUrlError):
            await safe_http_get_bytes("https://public.example/paper.pdf", max_bytes=1024 * 1024)


def test_wave0_detect_lan_hosts_includes_tailscale_and_supervisor_upstreams() -> None:
    from openresearchstudio.api.routers.snippets import _detect_interface_ips

    fake_nics = {
        "lo": [SimpleNamespace(family=socket.AF_INET, address="127.0.0.1")],
        "tailscale0": [
            SimpleNamespace(family=socket.AF_INET, address="100.64.0.10"),
            SimpleNamespace(family=socket.AF_INET6, address="fd7a:115c:a1e0::1"),
        ],
        "eth0": [SimpleNamespace(family=socket.AF_INET, address="192.0.2.51")],
        "docker0": [SimpleNamespace(family=socket.AF_INET, address="172.17.0.1")],
        "br-abc123": [SimpleNamespace(family=socket.AF_INET, address="192.168.144.1")],
        "virbr0": [SimpleNamespace(family=socket.AF_INET, address="192.168.122.1")],
        "eth_ll": [SimpleNamespace(family=socket.AF_INET6, address="fe80::1%eth0")],
    }
    with patch("psutil.net_if_addrs", return_value=fake_nics):
        hosts = detect_lan_hosts()
        ts_ips, lan_ips = _detect_interface_ips()
    assert "100.64.0.10" in hosts
    assert "192.0.2.51" in hosts
    for excluded in ("127.0.0.1", "fe80::1", "172.17.0.1", "192.168.144.1", "192.168.122.1"):
        assert excluded not in hosts
        assert excluded not in ts_ips
        assert excluded not in lan_ips
    # Prefer Tailscale IPv4 over redundant IPv6 in UI candidate chips
    assert ts_ips == ["100.64.0.10"]
    assert lan_ips == ["192.0.2.51"]

    # _snapshot_provider_from_supervisor reads `_upstreams`
    fake_tracker = SimpleNamespace(enabled=True, startup_mode="on_demand", state="unknown")
    fake_sup = SimpleNamespace(_upstreams={"arxiv": SimpleNamespace(tracker=fake_tracker)})
    snaps = _snapshot_provider_from_supervisor(fake_sup)()
    assert len(snaps) == 1
    assert snaps[0]["startup_mode"] == "on_demand"


@pytest.mark.asyncio
async def test_wave0_registry_passes_startup_mode_on_demand() -> None:
    from openresearchstudio.engine.registry import UpstreamRegistry

    fake_pool_adapter = MagicMock()
    fake_tracker = MagicMock()
    fake_pool_adapter.register_server.return_value = (MagicMock(), fake_tracker)

    reg = UpstreamRegistry(
        pool_health_adapter=fake_pool_adapter,
        provider_factory=lambda _spec: MagicMock(),
    )
    spec = UpstreamSpec(slug="ondemand-srv", transport="stdio", command="echo", startup_mode="on_demand")
    with patch.object(reg, "_create_provider", return_value=MagicMock()), patch.object(reg, "broadcast_tools_changed"):
        await reg.add_upstream(spec, sync_catalog=False, broadcast=False)
    fake_pool_adapter.register_server.assert_called_once_with(spec, startup_mode="on_demand")
    fake_tracker.transition_to.assert_not_called()


def test_wave0_latex_no_shell_escape_and_openin_any(tmp_path: Path) -> None:
    ms = tmp_path / "manuscript"
    ms.mkdir()
    secret_file = tmp_path / "secret.txt"
    secret_file.write_text("TOP_SECRET_LEAK", encoding="utf-8")
    tex = ms / "main.tex"
    tex.write_text(
        r"\documentclass{article}\begin{document}\section{Test}Hello.\input{"
        + str(secret_file)
        + r"}\end{document}",
        encoding="utf-8",
    )
    import shutil

    has_latex = bool(shutil.which("latexmk") or shutil.which("pdflatex"))
    if has_latex:
        res = compile_latex_to_pdf(tmp_path, tex_rel_path="manuscript/main.tex")
        assert "TOP_SECRET_LEAK" not in (res.get("log_excerpt") or "")
        # Either compilation fails due to openin_any=p or pdf does not contain secret text
        if res["ok"] and res.get("pdf_rel_path"):
            from openresearchstudio.studio.doc_readers import read_pdf_text

            txt = read_pdf_text(tmp_path / res["pdf_rel_path"])
            assert "TOP_SECRET_LEAK" not in txt.get("content", "")

    # Verify export_manuscript_docx rejects \input{/etc/passwd} before launching pandoc
    bad_tex = ms / "evil.tex"
    bad_tex.write_text(r"\documentclass{article}\begin{document}\input{/etc/passwd}\end{document}", encoding="utf-8")
    with pytest.raises(PermissionError, match="unsafe manuscript include"):
        export_manuscript_docx(tmp_path, source_rel_path="manuscript/evil.tex")

    # Normal compile + pandoc docx export still succeeds when external tools are installed
    tex.write_text(r"\documentclass{article}\begin{document}\section{Intro}Clean text.\end{document}", encoding="utf-8")
    if has_latex:
        ok_pdf = compile_latex_to_pdf(tmp_path, tex_rel_path="manuscript/main.tex")
        assert ok_pdf["ok"] is True
    if shutil.which("pandoc"):
        ok_docx = export_manuscript_docx(tmp_path, source_rel_path="manuscript/main.tex")
        assert ok_docx["ok"] is True


# ---------------------------------------------------------------------------
# End-to-end remote machine session (Tailscale HTTP MCP on isolated tmp_path)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_v14_remote_machine_end_to_end_isolated_db(tmp_path: Path) -> None:
    cfg = EnvConfig(
        data_dir=tmp_path,
        master_key_file=tmp_path / "master.key",
        env_file=tmp_path / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        m_repo = MachineRepository(conn)
        a_repo = AgentRepository(conn)
        t_repo = ClientTokenRepository(conn)

        remote_m = await m_repo.create(slug="remote-laptop", display_name="Remote Laptop", enabled=True)
        lead_ag = await a_repo.create(
            machine_id=remote_m.id,
            slug="lead-researcher",
            display_name="Lead",
            client_type=ClientType.CLAUDE_CODE,
            enabled=True,
        )
        rev_ag = await a_repo.create(
            machine_id=remote_m.id,
            slug="reviewer",
            display_name="Reviewer",
            client_type=ClientType.CLAUDE_CODE,
            enabled=True,
        )
        issued_lead = await issue_client_token(t_repo, agent_id=lead_ag.id, label="remote-lead")
        issued_rev = await issue_client_token(t_repo, agent_id=rev_ag.id, label="remote-rev")
        await app.state.policy_engine.reload(
            server_repo=app.state.server_repo if hasattr(app.state, "server_repo") else __import__("openresearchstudio.db.repositories", fromlist=["UpstreamServerRepository"]).UpstreamServerRepository(conn),
            machine_repo=m_repo,
            agent_repo=a_repo,
            token_repo=t_repo,
            rule_repo=__import__("openresearchstudio.db.repositories", fromlist=["AccessRuleRepository"]).AccessRuleRepository(conn),
        )

        # Ensure UpstreamPhiGuardMiddleware blocks unreviewed high-PHI & on_read_resource
        phi_mw = UpstreamPhiGuardMiddleware()
        phi_mw.set_db_conn(conn)

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8790") as ac:
            lead_path = "/p/remote-laptop/lead-researcher/mcp"
            rev_path = "/p/remote-laptop/reviewer/mcp"
            h_lead = await _mcp_init(ac, lead_path, issued_lead.plaintext)
            h_rev = await _mcp_init(ac, rev_path, issued_rev.plaintext)

            # 1. Create project
            cp = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__create_project", {"name": "Remote Study"}))
            proj_id = cp["project"]["id"]
            proj_root = Path(cp["project"]["root_path"])

            # 2. Verify studio__add_upstream_server rejects stdio and loopback SSRF
            r_stdio = await _mcp_call(
                ac,
                lead_path,
                h_lead,
                "studio__add_upstream_server",
                {"slug": "bad-stdio", "display_name": "Bad", "transport": "stdio", "command": "/bin/sh", "args": ["-c", "id"]},
            )
            assert r_stdio.get("result", {}).get("isError") is True or "error" in r_stdio

            r_ssrf = await _mcp_call(
                ac,
                lead_path,
                h_lead,
                "studio__add_upstream_server",
                {"slug": "bad-ssrf", "display_name": "Bad", "transport": "streamable_http", "url": "http://127.0.0.1:8790/mcp", "enabled": True},
            )
            assert r_ssrf.get("result", {}).get("isError") is True or "error" in r_ssrf

            # 3. Link dataset blocking: state.db, .env, /etc/passwd, and remote host path outside allowed_data_roots
            for bad_p in (str(tmp_path / "state.db"), "/etc/passwd", str(tmp_path / ".env")):
                r_bad_ds = await _mcp_call(
                    ac,
                    lead_path,
                    h_lead,
                    "studio__link_local_dataset",
                    {"local_path": bad_p, "project_id": proj_id},
                )
                assert r_bad_ds.get("result", {}).get("isError") is True or "error" in r_bad_ds

            outside_dir = tmp_path / "outside_data"
            outside_dir.mkdir()
            (outside_dir / "pub.csv").write_text("subject_id,score\nS1,0.5\nS2,0.8\n", encoding="utf-8")
            r_unapproved = await _mcp_call(
                ac,
                lead_path,
                h_lead,
                "studio__link_local_dataset",
                {"local_path": str(outside_dir), "project_id": proj_id, "privacy_tier": "public"},
            )
            assert r_unapproved.get("result", {}).get("isError") is True or "error" in r_unapproved

            # Approve outside_dir via Admin REST preferences, then link succeeds!
            r_pref = await ac.put(
                "/api/v1/studio/preferences",
                json={"allowed_data_roots": [str(outside_dir)]},
            )
            assert r_pref.status_code == 200
            pub_ds = _tool_json(
                await _mcp_call(
                    ac,
                    lead_path,
                    h_lead,
                    "studio__link_local_dataset",
                    {"local_path": str(outside_dir), "name": "Public Cohort", "project_id": proj_id, "privacy_tier": "public"},
                )
            )["dataset"]
            pub_id8 = pub_ds["id"][:8]

            # Directory-dataset listing & nested file read!
            la = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__list_artifacts", {"project_id": proj_id, "prefix": "data/"}))
            assert any(f["path"].endswith(f"-{pub_id8}/pub.csv") for f in la["files"])
            nested_path = next(f["path"] for f in la["files"] if f["path"].endswith(f"-{pub_id8}/pub.csv"))
            nested_read = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": nested_path}))
            assert "subject_id,score" in nested_read["content"]

            # 4. Rich document & visual figure reading: PDF text, PDF ImageContent, PNG ImageContent, DOCX, XLSX, ZIP member
            ms_dir = proj_root / "manuscript"
            ms_dir.mkdir(parents=True, exist_ok=True)
            (ms_dir / "main.tex").write_text(
                r"\documentclass{article}\begin{document}\section{Intro}Remote PDF proof token XYZ123.\end{document}",
                encoding="utf-8",
            )
            import shutil

            has_latex = bool(shutil.which("latexmk") or shutil.which("pdflatex"))
            has_pandoc = bool(shutil.which("pandoc"))
            has_pdftotext = bool(shutil.which("pdftotext"))
            has_pdftoppm = bool(shutil.which("pdftoppm"))
            if has_latex or has_pandoc:
                fmt = "both" if (has_latex and has_pandoc) else ("pdf" if has_latex else "docx")
                comp = _tool_json(
                    await _mcp_call(ac, lead_path, h_lead, "studio__compile_manuscript", {"project_id": proj_id, "format": fmt})
                )
                if has_latex:
                    assert comp["pdf"]["ok"] is True
                if has_pandoc:
                    assert comp["docx"]["ok"] is True

            if has_latex and has_pdftotext:
                pdf_txt = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "manuscript/main.pdf"}))
                assert "XYZ123" in pdf_txt["content"]

            if has_latex and has_pdftoppm:
                pdf_img_rpc = await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "manuscript/main.pdf", "mode": "image", "page_start": 1, "page_end": 1})
                assert any(b.get("type") == "image" and b.get("mimeType") == "image/png" for b in pdf_img_rpc["result"]["content"])

            fig_path = proj_root / "figures" / "plot.png"
            fig_path.parent.mkdir(parents=True, exist_ok=True)
            fig_path.write_bytes(_make_minimal_png(12, 10))
            fig_rpc = await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "figures/plot.png"})
            assert any(b.get("type") == "image" and b.get("mimeType") == "image/png" for b in fig_rpc["result"]["content"])

            _make_minimal_docx(proj_root / "notes" / "memo.docx", "DocxBodyToken789")
            docx_txt = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "notes/memo.docx"}))
            assert "DocxBodyToken789" in docx_txt["content"]

            _make_minimal_xlsx(proj_root / "results" / "table.xlsx")
            xlsx_txt = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "results/table.xlsx"}))
            assert "S01" in xlsx_txt["content"] and "0.91" in xlsx_txt["content"]

            zip_path = proj_root / "scratch" / "bundle.zip"
            zip_path.parent.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(zip_path, "w") as zf:
                zf.writestr("sub/info.txt", "ZipMemberSecretOk")
            zm = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "scratch/bundle.zip", "mode": "zip_member", "zip_member": "sub/info.txt"}))
            assert "ZipMemberSecretOk" in zm["content"]

            # 5. Surgical edits on write_project_file
            _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__write_project_file", {"project_id": proj_id, "rel_path": "notes/plan.md", "content": "Line A\nalpha = 1\nLine C\n"}))
            patched = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__write_project_file", {"project_id": proj_id, "rel_path": "notes/plan.md", "edits": [{"old_text": "alpha = 1", "new_text": "alpha = 2"}]}))
            assert patched["edits_applied"] == [{"index": 0, "replacements": 1}]
            read_p = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__read_artifact", {"project_id": proj_id, "rel_path": "notes/plan.md"}))
            assert "alpha = 2" in read_p["content"]

            # 6. studio__run_project_job blocked while allow_remote_job_exec=False, works when enabled
            script_res = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__write_project_file", {"project_id": proj_id, "rel_path": "src/analyze.py", "content": "print('RUN_OK ssn=123-45-6789')\n"}))
            assert script_res.get("rel_path") or script_res.get("path") or script_res.get("status") == "ok"
            job_denied = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__run_project_job", {"project_id": proj_id, "action": "start", "entrypoint": "src/analyze.py"}))
            assert job_denied["status"] == "REMOTE_EXEC_DISABLED"

            await ac.put("/api/v1/studio/preferences", json={"allow_remote_job_exec": True})
            job_ok = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__run_project_job", {"project_id": proj_id, "action": "start", "entrypoint": "src/analyze.py", "wait_s": 10}))
            assert job_ok["status"] == "completed"
            assert "RUN_OK" in job_ok["stdout_tail"]
            assert "123-45-6789" not in job_ok["stdout_tail"]  # PHI scrubbed!

            # Reject script outside src/tests/scripts
            bad_ep = await _mcp_call(ac, lead_path, h_lead, "studio__run_project_job", {"project_id": proj_id, "action": "start", "entrypoint": "notes/plan.py"})
            assert bad_ep.get("result", {}).get("isError") is True or "error" in bad_ep

            # 7. Binary/non-CSV directory dataset pilot summary (no IsADirectoryError)
            bin_dir = outside_dir / "edf_cohort"
            bin_dir.mkdir()
            (bin_dir / "s01.edf").write_bytes(b"0       " + b"X" * 248)
            bin_ds = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__link_local_dataset", {"local_path": str(bin_dir), "name": "EDF Signals", "project_id": proj_id, "privacy_tier": "public"}))["dataset"]
            bin_pilot = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__run_pilot_dry_run", {"dataset_id": bin_ds["id"]}))
            assert bin_pilot["format_mode"] == "directory_summary"
            assert bin_pilot["extension_counts"].get(".edf") == 1

            # 8. Peer review round-trip: prepare_review_packet uses caller machine slug + list_reviews reads reports
            pkt = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__prepare_review_packet", {"project_id": proj_id}))["packet"]
            assert "/p/remote-laptop/reviewer/mcp" in pkt["roles"][0]["prompt"]
            _tool_json(await _mcp_call(ac, rev_path, h_rev, "studio__submit_review_report", {"project_id": proj_id, "packet_id": pkt["id"], "reviewer_role": "statistical_methods_reviewer", "verdict": "minor_revision", "findings": [{"issue": "Check GroupKFold"}]}))
            revs = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__list_reviews", {"project_id": proj_id}))
            assert revs["total"] == 1
            assert revs["packets"][0]["reports"][0]["verdict"] == "minor_revision"

            # 9. Checklists: reviewer reads, denied write; lead-researcher updates
            cl_list = _tool_json(await _mcp_call(ac, rev_path, h_rev, "studio__manage_checklists", {"project_id": proj_id, "action": "list"}))
            assert cl_list["total_count"] >= 0
            if cl_list["checklists"] and cl_list["checklists"][0]["items"]:
                cid = cl_list["checklists"][0]["id"]
                iid = cl_list["checklists"][0]["items"][0]["id"]
                r_cl_deny = await _mcp_call(ac, rev_path, h_rev, "studio__manage_checklists", {"project_id": proj_id, "action": "update", "checklist_id": cid, "item_id": iid, "checked": True})
                assert r_cl_deny.get("result", {}).get("isError") is True or "error" in r_cl_deny
                r_cl_ok = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__manage_checklists", {"project_id": proj_id, "action": "update", "checklist_id": cid, "item_id": iid, "checked": True, "note": "Verified"}))
                assert r_cl_ok["count"] == 1

            # 10. Search workspace + gate details + manage_papers + custom journal + task delete
            sw = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__search_workspace", {"project_id": proj_id, "query": "alpha = 2"}))
            assert any(m["path"] == "notes/plan.md" for m in sw["matches"])

            gd = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__get_gate_status", {"project_id": proj_id, "include_details": True}))
            assert "artifact_checks" in gd and "analysis_runs" in gd

            imp = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__manage_papers", {"project_id": proj_id, "action": "import_bib", "raw_text": "@article{smith2025,\n title={Remote Test Paper},\n author={Jane Smith},\n year={2025},\n doi={10.1000/remote2025}\n}"}))
            assert imp["imported_count"] == 1
            pid_saved = imp["papers"][0]["paper_id"]
            _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__manage_papers", {"project_id": proj_id, "action": "update", "paper_id": pid_saved, "reading_status": "read", "notes": "Solid"}))
            unlinked = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__manage_papers", {"project_id": proj_id, "action": "unlink", "paper_id": pid_saved}))
            assert unlinked["unlinked"] is True

            sel_j = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__select_journal", {"project_id": proj_id, "custom_journal": {"name": "Custom BME Journal", "keywords": ["remote", "biosignal"], "abstract_max_words": 150}}))
            assert sel_j["target_journal_id"] == "custom_bme_journal"
            mj = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__match_journals", {"keywords": ["biosignal"]}))
            assert any(j["id"] == "custom_bme_journal" for j in mj["matches"])

            t_new = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__update_human_ai_task", {"project_id": proj_id, "title": "Temp task"}))["task"]
            t_del = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__update_human_ai_task", {"project_id": proj_id, "task_id": t_new["id"], "delete": True}))
            assert t_del["deleted"] is True

            # 11. workspace_git_ops: log, diff, mkdir, move, extract_zip, delete_scratch, block human revert
            gl = _tool_json(await _mcp_call(ac, rev_path, h_rev, "studio__workspace_git_ops", {"project_id": proj_id, "action": "log"}))
            assert gl["total"] >= 1
            gd_res = _tool_json(await _mcp_call(ac, rev_path, h_rev, "studio__workspace_git_ops", {"project_id": proj_id, "action": "diff", "commit_sha": gl["commits"][0]["sha"]}))
            assert gd_res["diff"]

            _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__workspace_git_ops", {"project_id": proj_id, "action": "mkdir", "rel_path": "scratch/sub"}))
            _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__workspace_git_ops", {"project_id": proj_id, "action": "extract_zip", "rel_path": "scratch/bundle.zip", "dest_rel_path": "scratch/unpacked"}))
            assert (proj_root / "scratch" / "unpacked" / "sub" / "info.txt").is_file()
            _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__workspace_git_ops", {"project_id": proj_id, "action": "delete_scratch", "rel_path": "scratch/unpacked", "recursive": True}))
            assert not (proj_root / "scratch" / "unpacked").exists()

            # Reject delete outside scratch
            del_bad = await _mcp_call(ac, lead_path, h_lead, "studio__workspace_git_ops", {"project_id": proj_id, "action": "delete_scratch", "rel_path": "notes/plan.md"})
            assert del_bad.get("result", {}).get("isError") is True or "error" in del_bad

            # Reject reverting human commit
            (proj_root / "notes" / "human.md").write_text("do not revert\n", encoding="utf-8")
            human_sha = commit_project_change(proj_root, ["notes/human.md"], message="human note", agent_role="human", phase="init", tool_name="ui")
            rev_bad = await _mcp_call(ac, lead_path, h_lead, "studio__workspace_git_ops", {"project_id": proj_id, "action": "revert_agent_commit", "commit_sha": human_sha})
            assert rev_bad.get("result", {}).get("isError") is True or "error" in rev_bad

            # 12. PHI clearance escalation via update_studio_config MUST NOT bypass PHI blocks!
            _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__update_studio_config", {"active_model_preset": "local-ollama"}))
            phi_dir = outside_dir / "phi_cohort"
            phi_dir.mkdir()
            (phi_dir / "patients.csv").write_text("mrn,age\n999999,45\n", encoding="utf-8")
            phi_ds = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__link_local_dataset", {"local_path": str(phi_dir), "name": "Unreviewed PHI", "project_id": proj_id, "privacy_tier": "deidentified"}))["dataset"]
            assert phi_ds["unreviewed_high_phi_count"] == 1
            # Pilot dry-run MUST block unreviewed high-PHI on cloud even when preset='local-ollama'!
            p_blk = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__run_pilot_dry_run", {"dataset_id": phi_ds["id"]}))
            assert p_blk["status"] == "PHI_EGRESS_BLOCKED"
            # Sandboxed job execution MUST also block when unreviewed high-PHI dataset is attached on cloud!
            j_blk = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__run_project_job", {"project_id": proj_id, "action": "start", "entrypoint": "src/analyze.py"}))
            assert j_blk["status"] == "PHI_EGRESS_BLOCKED"
            # UpstreamPhiGuardMiddleware on_read_resource blocks unreviewed high-PHI dataset path
            # OpenResearchStudio namespaced resource URI format: `{scheme}://{slug}/{path}`
            fake_ctx = SimpleNamespace(message=SimpleNamespace(uri=f"file://duckdb/{str(phi_dir).lstrip('/')}/patients.csv"))
            with patch("openresearchstudio.engine.auth_middleware.get_access_token", return_value=SimpleNamespace(claims={"principal": SimpleNamespace(machine_id=remote_m.id, machine_slug="remote-laptop")})):
                with pytest.raises(ToolError, match="PHI_UPSTREAM_BLOCKED"):
                    await phi_mw.on_read_resource(fake_ctx, lambda _c: None)
            # Search workspace include_data=True blocked on cloud
            sw_blk = _tool_json(await _mcp_call(ac, lead_path, h_lead, "studio__search_workspace", {"project_id": proj_id, "query": "999999", "include_data": True}))
            assert sw_blk["status"] == "PHI_EGRESS_BLOCKED"

            # 13. studio__download_open_dataset: host allowlist, valid CSV ingest, and zip-slip rejection
            dl_bad_host = await _mcp_call(
                ac,
                lead_path,
                h_lead,
                "studio__download_open_dataset",
                {"url": "https://evil.example/data.csv", "project_id": proj_id},
            )
            assert dl_bad_host.get("result", {}).get("isError") is True or "error" in dl_bad_host

            async def _fake_stream_csv(url: str, dest_path: Path, **_kwargs):
                data = b"subject_id,val\nS1,1.2\nS2,3.4\n"
                dest_path.write_bytes(data)
                return {
                    "final_url": url,
                    "content_type": "text/csv",
                    "content_disposition": 'attachment; filename="cohort.csv"',
                    "size_bytes": len(data),
                    "sha256": "deadbeef",
                }

            with (
                patch("openresearchstudio.mcp_server.studio_provider.check_preflight_budget", return_value={"ok": True}),
                patch("openresearchstudio.studio.network_security.safe_http_stream_to_file", side_effect=_fake_stream_csv),
            ):
                dl_ok = _tool_json(
                    await _mcp_call(
                        ac,
                        lead_path,
                        h_lead,
                        "studio__download_open_dataset",
                        {"url": "https://zenodo.org/records/123/files/cohort.csv", "name": "Zenodo Cohort", "project_id": proj_id},
                    )
                )["dataset"]
            assert dl_ok["name"] == "Zenodo Cohort"
            assert dl_ok["source_kind"] == "open_download"

            async def _fake_stream_zipslip(url: str, dest_path: Path, **_kwargs):
                with zipfile.ZipFile(dest_path, "w") as zf:
                    zf.writestr("../escape.txt", "boom")
                return {
                    "final_url": url,
                    "content_type": "application/zip",
                    "content_disposition": 'attachment; filename="bad.zip"',
                    "size_bytes": dest_path.stat().st_size,
                    "sha256": "badzip",
                }

            with (
                patch("openresearchstudio.mcp_server.studio_provider.check_preflight_budget", return_value={"ok": True}),
                patch("openresearchstudio.studio.network_security.safe_http_stream_to_file", side_effect=_fake_stream_zipslip),
            ):
                dl_slip = await _mcp_call(
                    ac,
                    lead_path,
                    h_lead,
                    "studio__download_open_dataset",
                    {"url": "https://zenodo.org/records/123/files/bad.zip", "project_id": proj_id},
                )
            assert dl_slip.get("result", {}).get("isError") is True or "error" in dl_slip

            # 14. studio__install_mcp_preset from remote machine grants ALLOW access rules on remote-laptop too
            with patch("openresearchstudio.studio.mcp_presets._register_server_safe", return_value=None):
                inst = _tool_json(
                    await _mcp_call(
                        ac,
                        lead_path,
                        h_lead,
                        "studio__install_mcp_preset",
                        {"preset_id": "fetch", "grant_roles": ["lead-researcher"]},
                    )
                )
            srv_id = inst["server"]["id"]
            cur_ar = await conn.execute(
                "SELECT scope_type, scope_id, effect FROM access_rules WHERE server_id = ?",
                (srv_id,),
            )
            ar_rows = await cur_ar.fetchall()
            await cur_ar.close()
            rule_pairs = {(str(r["scope_type"]), str(r["scope_id"]), str(r["effect"])) for r in ar_rows}
            assert ("machine", remote_m.id, "allow") in rule_pairs
            assert ("agent", lead_ag.id, "allow") in rule_pairs
