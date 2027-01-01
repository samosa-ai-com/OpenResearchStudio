from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig


def _make_client(tmp_path: Path) -> TestClient:
    data = tmp_path / "data"
    app = create_gateway_app(
        config=EnvConfig(
            data_dir=data,
            master_key_file=data / "master.key",
            env_file=data / ".env",
            host="127.0.0.1",
            port=8790,
            no_auth=True,
        )
    )
    return TestClient(app)


def test_comment_anchors_edit_reply_delete_and_contract_sync(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        create_res = client.post(
            "/api/v1/studio/projects",
            json={"name": "Comments M2 Study", "slug": "comments-m2"},
        )
        assert create_res.status_code == 201, create_res.text

        # Seed a text artifact so SHA-256 anchoring works
        write_res = client.put(
            "/api/v1/studio/projects/comments-m2/file",
            json={"rel_path": "notes/summary.md", "content": "# Title\n\nLine 3\nLine 4\nLine 5\n"},
        )
        assert write_res.status_code == 200, write_res.text

        # 1. Whole-file comment with empty anchor {} (no fake line_start: 1)
        whole = client.post(
            "/api/v1/studio/projects/comments-m2/comments",
            json={
                "artifact_path": "notes/summary.md",
                "artifact_kind": "text",
                "anchor": {},
                "body": "Overall structure looks good.",
                "severity": "note",
            },
        )
        assert whole.status_code == 201, whole.text
        whole_c = whole.json()["comment"]
        assert whole_c["anchor"] == {}

        # 2. Text line-range + quote comment
        quoted = client.post(
            "/api/v1/studio/projects/comments-m2/comments",
            json={
                "artifact_path": "notes/summary.md",
                "artifact_kind": "text",
                "anchor": {"line_start": 3, "line_end": 5, "quote": "Line 3 Line 4 Line 5"},
                "body": "Tighten these three lines.",
                "severity": "suggestion",
            },
        )
        assert quoted.status_code == 201, quoted.text
        cid = quoted.json()["comment"]["id"]
        assert quoted.json()["comment"]["anchor"] == {
            "line_start": 3,
            "line_end": 5,
            "quote": "Line 3 Line 4 Line 5",
        }

        # 3. PDF page + quote comment
        pdf_c = client.post(
            "/api/v1/studio/projects/comments-m2/comments",
            json={
                "artifact_path": "literature/paper.pdf",
                "artifact_kind": "pdf",
                "anchor": {"page": 2, "quote": "External validation AUROC was 0.89."},
                "body": "Compare with our cohort.",
                "severity": "blocker",
            },
        )
        assert pdf_c.status_code == 201, pdf_c.text
        assert pdf_c.json()["comment"]["anchor"]["page"] == 2

        # 4. Reply syncs project_id cleanly
        rep = client.post(f"/api/v1/studio/comments/{cid}/reply", json={"body": "Will revise."})
        assert rep.status_code == 201, rep.text
        assert rep.json()["reply"]["project_id"]

        # 5. Reject blank body edit with 400
        bad_patch = client.patch(f"/api/v1/studio/comments/{cid}", json={"body": "   "})
        assert bad_patch.status_code == 400

        # 6. Edit body + severity + status returns project_id
        good_patch = client.patch(
            f"/api/v1/studio/comments/{cid}",
            json={"body": "Updated note.", "severity": "blocker"},
        )
        assert good_patch.status_code == 200, good_patch.text
        patch_data = good_patch.json()
        assert patch_data["body"] == "Updated note."
        assert patch_data["severity"] == "blocker"
        assert patch_data["project_id"]

        # 7. Delete cascades replies and returns project_id
        del_res = client.delete(f"/api/v1/studio/comments/{cid}")
        assert del_res.status_code == 200, del_res.text
        assert del_res.json()["deleted"] == cid
        assert del_res.json()["project_id"] == patch_data["project_id"]

        # 8. Confirm comment removed from listing while whole-file & PDF remain
        listed = client.get("/api/v1/studio/projects/comments-m2/comments")
        assert listed.status_code == 200
        ids = {c["id"] for c in listed.json()["comments"]}
        assert cid not in ids
        assert whole_c["id"] in ids
        assert pdf_c.json()["comment"]["id"] in ids
        assert any(c["file_missing"] for c in listed.json()["comments"] if c["id"] == pdf_c.json()["comment"]["id"])

        # 9. Deleting again returns 404
        assert client.delete(f"/api/v1/studio/comments/{cid}").status_code == 404
