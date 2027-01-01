"""Unit tests for upgraded PHI scanner heuristics, per-column attribution & format coverage."""

from __future__ import annotations

import gzip
import json
import subprocess
import zipfile
from pathlib import Path
from unittest.mock import patch

from openresearchstudio.studio.auditors.phi_scanner import scan_columns, scan_path, scan_text


def test_ssa_validated_ssn_and_biomedical_false_positive_guards() -> None:
    # Real SSN format still caught
    assert any(h["kind"] == "text_ssn" for h in scan_text("SSN: 123-45-6789"))
    # Invalid SSA area/group/serial numbers ignored
    assert scan_text("Dummy 000-00-0000 and 666-12-3456 and 900-12-3456 and 123-00-4567 and 123-45-0000") == []

    # Biomedical terms stay clean while HIPAA Safe Harbor columns trigger
    safe = ["mrna_expression", "dobutamine_dose", "phoneme_label", "mobile_imu_x", "phone_accel", "subject_id"]
    assert scan_columns(safe) == []

    hipaa_cols = ["mother_name", "medicare_id", "discharge_date", "dod"]
    hits = scan_columns(hipaa_cols)
    assert {h["column"] for h in hits} == set(hipaa_cols)
    assert {h["column"]: h["severity"] for h in hits} == {
        "mother_name": "high",
        "medicare_id": "high",
        "discharge_date": "medium",
        "dod": "medium",
    }


def test_csv_per_column_attribution_age_over_89_dates_and_strided_sampling(tmp_path: Path) -> None:
    csv_file = tmp_path / "cohort.csv"
    rows = ["subject_id,age,visit_dt,notes"]
    for i in range(300):
        age = 92 if i == 10 else 45
        note = "SSN 123-45-6789" if i == 250 else "normal"
        dt = f"2026-01-{(i % 28) + 1:02d}"
        rows.append(f"S{i},{age},{dt},{note}")
    csv_file.write_text("\n".join(rows) + "\n", encoding="utf-8")

    res = scan_path(csv_file)
    assert res["files_scanned"] == 1
    by_kind = {f["kind"]: f for f in res["findings"]}
    # Strided sampling caught SSN at row 250 and attributed it to `notes`
    assert by_kind["text_ssn"]["column"] == "notes"
    # HIPAA Safe Harbor Age > 89 flagged
    assert by_kind["hipaa_age_over_89"]["column"] == "age"
    # Exact calendar date column flagged
    assert by_kind["hipaa_exact_date_column"]["column"] == "visit_dt"


def test_xlsx_all_sheets_and_inline_strings(tmp_path: Path) -> None:
    xlsx_path = tmp_path / "multi.xlsx"
    with zipfile.ZipFile(xlsx_path, "w") as zf:
        zf.writestr("xl/sharedStrings.xml", "<si><t>subject_id</t></si>")
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<sheetData><row r="1"><c t="s"><v>0</v></c></row></sheetData>',
        )
        zf.writestr(
            "xl/worksheets/sheet2.xml",
            '<sheetData><row r="1"><c t="inlineStr"><is><t>medicaid_number</t></is></c></row></sheetData>',
        )
    res = scan_path(xlsx_path)
    assert res["files_scanned"] == 1
    assert any(f["kind"] == "phi_column" and f["column"] == "medicaid_number" for f in res["findings"])


def test_json_and_jsonl_structural_key_scanning(tmp_path: Path) -> None:
    jpath = tmp_path / "meta.json"
    jpath.write_text(json.dumps({"records": [{"patient_name": "Jane", "mrn": "999999"}]}), encoding="utf-8")
    jres = scan_path(jpath)
    cols = {f.get("column") for f in jres["findings"] if f["kind"] == "phi_column"}
    assert {"patient_name", "mrn"}.issubset(cols)

    jlpath = tmp_path / "meta.jsonl"
    jlpath.write_text('{"id": 1, "guardian_name": "Alex"}\n', encoding="utf-8")
    jlres = scan_path(jlpath)
    assert any(f.get("column") == "guardian_name" for f in jlres["findings"])


def test_edf_plus_underscore_name_and_anonymous_passthrough(tmp_path: Path) -> None:
    bad_hdr = bytearray(b" " * 256)
    bad_hdr[0:8] = b"0       "
    bad_hdr[8:88] = b"123456 M X Doe_John".ljust(80)
    (tmp_path / "bad.edf").write_bytes(bytes(bad_hdr))
    assert any(f["kind"] == "edf_patient_header" for f in scan_path(tmp_path / "bad.edf")["findings"])

    good_hdr = bytearray(b" " * 256)
    good_hdr[0:8] = b"0       "
    good_hdr[8:88] = b"sub-01 F X X".ljust(80)
    (tmp_path / "good.edf").write_bytes(bytes(good_hdr))
    assert scan_path(tmp_path / "good.edf")["findings"] == []


def test_dicom_extended_tags_and_nifti_header(tmp_path: Path) -> None:
    dcm = bytearray(b"\x00" * 128 + b"DICM")
    # PatientAddress (0010,1040) -> high, InstitutionName (0008,0080) -> medium
    dcm += b"\x10\x00\x40\x10LO\x0c\x00123 Main St "
    dcm += b"\x08\x00\x80\x00LO\x0c\x00General Hosp"
    (tmp_path / "ext.dcm").write_bytes(bytes(dcm))
    dcm_hits = {f["kind"]: f["severity"] for f in scan_path(tmp_path / "ext.dcm")["findings"]}
    assert dcm_hits["dicom_patientaddress"] == "high"
    assert dcm_hits["dicom_institutionname"] == "medium"

    nii_hdr = bytearray(348)
    nii_hdr[148:172] = b"Patient: John Doe 123456"
    nii_path = tmp_path / "brain.nii.gz"
    with gzip.open(nii_path, "wb") as fh:
        fh.write(bytes(nii_hdr))
    nii_res = scan_path(nii_path)
    assert nii_res["files_scanned"] == 1
    assert any(f["kind"] == "nifti_patient_header" for f in nii_res["findings"])


def test_scanned_pdf_no_text_layer_and_unscanned_binary_container(tmp_path: Path) -> None:
    pdf = tmp_path / "scanned.pdf"
    pdf.write_bytes(b"%PDF-1.4\n" + b"0" * 1024)
    fake_empty = subprocess.CompletedProcess(args=["pdftotext"], returncode=0, stdout="   \n", stderr="")
    with (
        patch("openresearchstudio.studio.auditors.phi_scanner.shutil.which", return_value="/usr/bin/pdftotext"),
        patch("openresearchstudio.studio.auditors.phi_scanner.subprocess.run", return_value=fake_empty),
    ):
        pdf_res = scan_path(pdf)
    assert any(
        f["kind"] == "phi_pdf_no_text_layer" and f["severity"] == "medium"
        for f in pdf_res["findings"]
    )

    h5 = tmp_path / "signals.h5"
    h5.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 64)
    h5_res = scan_path(h5)
    assert h5_res["files_scanned"] == 0
    assert h5_res["unscanned_count"] == 1
    assert h5_res["unscanned_files"] == [{"file": "signals.h5", "reason": "binary_container_unscanned"}]


def test_phi_column_mag_allowlist_is_token_bounded() -> None:
    """'mag' allowlist must not skip columns like patient_name_image or ssn_damaged."""
    from openresearchstudio.studio.auditors.phi_scanner import scan_columns

    hits = scan_columns(["patient_name_image", "dob_image", "mag_email", "ssn_damaged", "mag_x", "imu_z"])
    flagged_cols = {h["column"] for h in hits}
    assert "patient_name_image" in flagged_cols
    assert "dob_image" in flagged_cols
    assert "ssn_damaged" in flagged_cols
    assert "mag_x" not in flagged_cols
    assert "imu_z" not in flagged_cols
