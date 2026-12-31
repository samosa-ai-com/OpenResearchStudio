"""Tests for v0.12: Dual-Format AI Publication, .ors/ continuity graph, Auditor #6 & Ed25519 signing."""

from __future__ import annotations

import json
import subprocess
import zipfile
from pathlib import Path

import pytest
import yaml

from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.auditors.dual_consistency import audit_dual_consistency
from openresearchstudio.studio.datasets import link_local_dataset, list_datasets
from openresearchstudio.studio.dual_pub import (
    MANIFEST_MAX_CHARS,
    ReleaseSigningService,
    compile_live_ors,
    verify_release_bundle,
)
from openresearchstudio.studio.journals import export_submission_bundle
from openresearchstudio.studio.paper_library import list_project_papers, upsert_paper_and_link
from openresearchstudio.studio.projects import (
    create_project,
    list_project_files,
    safe_read_project_file,
    sync_project_contracts,
)
from openresearchstudio.studio.provenance import hash_directory
from openresearchstudio.studio.state_machine import get_gates


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


@pytest.mark.asyncio
async def test_live_ors_claims_dual_pub_ro_crate_croissant_and_ed25519(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    att = AttestationService.from_data_dir(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Dual Pub Study")
        root = Path(proj["root_path"])

        # Add custom author metadata to project.yaml -> must survive sync_project_contracts!
        py_path = root / "project.yaml"
        meta = yaml.safe_load(py_path.read_text(encoding="utf-8"))
        meta["authors"] = [{"given_names": "Ada", "family_names": "Lovelace", "orcid": "0000-0000-0000-0001"}]
        meta["license"] = "MIT"
        py_path.write_text(yaml.safe_dump(meta, sort_keys=False), encoding="utf-8")

        # Attach restricted-phi tabular dataset (must emit 0-row CSV stub, zero patient values!)
        phi_csv = tmp_path / "clinical_phi.csv"
        phi_csv.write_text("patient_name,age,score\nSECRET_PATIENT,62,0.91\n", encoding="utf-8")
        await link_local_dataset(conn, attestation=att, project_id=proj["id"], name="Clinical Cohort", local_path=phi_csv, privacy_tier="restricted-phi")

        # Results + manuscript with inline HTML, LaTeX comment, and \orsnum markers + numeric_links.json
        (root / "results").mkdir(exist_ok=True)
        (root / "results" / "metrics.json").write_text(json.dumps({"auc": 0.9123, "f1": 0.85}), encoding="utf-8")
        (root / "src").mkdir(exist_ok=True)
        (root / "src" / "train.py").write_text("print('ok')\n", encoding="utf-8")
        (root / "manuscript" / "main.tex").write_text(
            "Model AUC was \\orsnum{results/metrics.json::auc:.3f}{0.912}.\n"
            "% ors-num: results/metrics.json::f1:.2f -> 0.85\n",
            encoding="utf-8",
        )
        (root / "manuscript" / "numeric_links.json").write_text(
            json.dumps({"links": [{"label": "auc", "source": "results/metrics.json::auc", "reported_value": "0.912", "format": ".3f"}]}),
            encoding="utf-8",
        )
        (root / "figures" / "fig1.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        (root / "figures" / "figures_manifest.json").write_text(json.dumps({"figures": [{"rel_path": "figures/fig1.png", "figure_label": "Fig 1"}]}), encoding="utf-8")

        await upsert_paper_and_link(conn, data_dir=tmp_path, project_id=proj["id"], project_root=root, title="Key Ref", authors=["A. Author"], year=2024, doi="10.1000/ref", purpose="core-cited")

        # sync_project_contracts preserves custom project.yaml metadata and builds .ors/ within budget
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=tmp_path)
        meta_after = yaml.safe_load(py_path.read_text(encoding="utf-8"))
        assert meta_after["license"] == "MIT"
        assert meta_after["authors"][0]["family_names"] == "Lovelace"

        # Commit project and ensure a second no-op sync keeps git status clean!
        subprocess.run(["git", "add", "-A"], cwd=root, check=True)
        subprocess.run(["git", "commit", "-m", "fixture"], cwd=root, check=True, capture_output=True)
        await sync_project_contracts(conn, project_id=proj["id"], data_dir=tmp_path)
        status = subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True, check=True).stdout.strip()
        assert status == ""

        # .ors/ excluded from hash_directory (no circular hash)
        hashed = hash_directory(root)
        assert not any(e["path"].startswith(".ors") for e in hashed["manifest"])

        compiled = await compile_live_ors(conn, proj, data_dir=tmp_path)
        assert compiled["manifest_chars"] <= MANIFEST_MAX_CHARS
        assert (root / ".ors" / "manifest.json").is_file()
        assert (root / ".ors" / "claims_index.json").is_file()
        assert (root / ".ors" / "repro_recipe.json").is_file()
        assert compiled["claims_count"] >= 3

        # Auditor #6 passes cleanly on consistent project
        datasets = await list_datasets(conn, project_id=proj["id"], allow_raw_rows=False, token_clearance="cloud")
        papers = await list_project_papers(conn, proj["id"], include_abstract=False)
        dual_ok = audit_dual_consistency(root, datasets=datasets, db_papers=papers)
        assert dual_ok["passed"] is True

        # Export full dual-format bundle + reproducibility code + Ed25519 signature
        gates = await get_gates(conn, proj["id"])
        exported = export_submission_bundle(
            project=proj,
            auditor_results={"dual_consistency": dual_ok},
            db_snapshot={"datasets": datasets, "papers": papers, "gates": gates, "runs": [], "figures": [], "revisions": []},
            data_dir=tmp_path,
            include_ai_publication=True,
            include_reproducibility_code=True,
        )
        bundle_zip = Path(exported["bundle_path"])
        with zipfile.ZipFile(bundle_zip, "r") as zf:
            names = set(zf.namelist())
            assert names == set(exported["included_paths"])
            assert "ai_publication/manifest.json" in names
            assert "ai_publication/claim_graph.jsonld" in names
            assert "ai_publication/repro_recipe.json" in names
            assert "ai_publication/croissant.json" in names
            assert "ro-crate-metadata.json" in names
            assert "CITATION.cff" in names
            assert "SHA256SUMS.txt" in names
            assert "SHA256SUMS.txt.sig" in names
            assert "ORS_SIGNING_KEY.pub" in names

            # No live_continuity in published manifest, no SECRET_PATIENT anywhere in AI publication or stubs!
            pub_manifest = json.loads(zf.read("ai_publication/manifest.json").decode("utf-8"))
            assert "live_continuity" not in pub_manifest
            stub_files = [n for n in names if n.startswith("ai_publication/schemas/")]
            assert len(stub_files) == 1
            stub_text = zf.read(stub_files[0]).decode("utf-8")
            assert "SECRET_PATIENT" not in stub_text

            # Strict RO-Crate hasPart invariant: every file @id exists in ZIP!
            crate = json.loads(zf.read("ro-crate-metadata.json").decode("utf-8"))
            root_entity = next(e for e in crate["@graph"] if e["@id"] == "./")
            for part in root_entity["hasPart"]:
                pid = part["@id"]
                if not pid.startswith("#"):
                    assert pid in names, f"Dangling RO-Crate part: {pid}"

            cff_text = zf.read("CITATION.cff").decode("utf-8")
            assert "Lovelace" in cff_text

        # Ed25519 + SHA256SUMS verification succeeds
        ver = verify_release_bundle(bundle_zip)
        assert ver["ok"] is True
        assert ver["signature_verified"] is True
        assert ver["signing_key_fingerprint"] == ReleaseSigningService.from_data_dir(tmp_path).key_fingerprint

        # Tampering breaks verification
        tampered = tmp_path / "tampered.zip"
        with zipfile.ZipFile(bundle_zip, "r") as zin, zipfile.ZipFile(tampered, "w") as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "CITATION.cff":
                    data += b"# tampered\n"
                zout.writestr(item, data)
        assert verify_release_bundle(tampered)["ok"] is False

        # Auditor #6 catches numeric mismatch drift
        (root / "manuscript" / "main.tex").write_text("Model AUC was \\orsnum{results/metrics.json::auc:.3f}{0.123}.\n", encoding="utf-8")
        dual_bad = audit_dual_consistency(root, datasets=datasets, db_papers=papers)
        assert dual_bad["passed"] is False
        assert any(f["kind"] == "dual_claim_numeric_mismatch" for f in dual_bad["findings"])

        # Pagination & line slicing helpers
        assert len(list_project_files(root, prefix="manuscript/", limit=1)) == 1
        sliced = safe_read_project_file(root, "manuscript/numeric_links.json", start_line=1, end_line=1)
        assert sliced["start_line"] == 1
    finally:
        await conn.close()
