"""Unlinking a dataset must never delete the user's work when Studio had to copy instead of link."""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import patch

import pytest

import openresearchstudio.app  # noqa: F401  (resolves the datasets/auditors import cycle)
from openresearchstudio.studio import datasets

DATASET_ID = "abcd1234-0000"


@pytest.fixture
def no_links() -> Iterator[None]:
    """Simulate a filesystem where symlinks, hard links, and junctions are all refused."""
    refused = OSError("A required privilege is not held by the client")
    with (
        patch.object(datasets.os, "symlink", side_effect=refused),
        patch.object(datasets.os, "link", side_effect=refused),
        patch.object(datasets.sys, "platform", "linux"),
    ):
        yield


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    return root


@pytest.fixture
def source_dir(tmp_path: Path) -> Path:
    src = tmp_path / "cohort"
    (src / "nested").mkdir(parents=True)
    (src / "a.csv").write_text("id\n1\n", encoding="utf-8")
    (src / "nested" / "b.csv").write_text("id\n2\n", encoding="utf-8")
    return src


def _data_names(project: Path) -> list[str]:
    return sorted(p.name for p in (project / "data").iterdir())


@pytest.mark.usefixtures("no_links")
def test_untouched_copy_is_removed_cleanly(project: Path, source_dir: Path) -> None:
    datasets._link_dataset_into_project(project, DATASET_ID, "Cohort", source_dir)
    assert _data_names(project) == ["cohort-abcd1234", "cohort-abcd1234.ors-copy.json"]

    assert datasets._unlink_dataset_from_project(project, DATASET_ID) == []
    assert _data_names(project) == []
    assert (source_dir / "a.csv").is_file()


@pytest.mark.usefixtures("no_links")
@pytest.mark.parametrize("change", ["add", "edit", "delete"])
def test_copy_with_user_changes_is_kept(project: Path, source_dir: Path, change: str) -> None:
    datasets._link_dataset_into_project(project, DATASET_ID, "Cohort", source_dir)
    copy = project / "data" / "cohort-abcd1234"
    if change == "add":
        (copy / "notes.txt").write_text("mine", encoding="utf-8")
    elif change == "edit":
        (copy / "a.csv").write_text("id\n99\n", encoding="utf-8")
    else:
        (copy / "a.csv").unlink()

    kept = datasets._unlink_dataset_from_project(project, DATASET_ID)
    assert kept == ["data/cohort-abcd1234-local-changes"]
    assert (project / kept[0] / "nested" / "b.csv").is_file()

    # Attaching again starts from a fresh copy, and a second set of changes does not collide.
    datasets._link_dataset_into_project(project, DATASET_ID, "Cohort", source_dir)
    (copy / "more.txt").write_text("mine too", encoding="utf-8")
    assert datasets._unlink_dataset_from_project(project, DATASET_ID) == [
        "data/cohort-abcd1234-local-changes-2"
    ]


def test_directory_without_a_copy_record_is_never_deleted(project: Path) -> None:
    unknown = project / "data" / "cohort-abcd1234"
    unknown.mkdir(parents=True)
    (unknown / "only-copy.csv").write_text("id\n1\n", encoding="utf-8")
    kept = datasets._unlink_dataset_from_project(project, DATASET_ID)
    assert (project / kept[0] / "only-copy.csv").is_file()


@pytest.mark.usefixtures("no_links")
def test_large_single_file_gets_a_pointer_instead_of_a_copy(project: Path, tmp_path: Path) -> None:
    big = tmp_path / "scan.bin"
    big.write_bytes(b"x" * 64)
    with patch.object(datasets, "_MAX_FALLBACK_COPY_BYTES", 16):
        datasets._link_dataset_into_project(project, DATASET_ID, "Scan", big)
    assert _data_names(project) == ["scan-abcd1234.ors-link.json"]
    datasets._unlink_dataset_from_project(project, DATASET_ID)
    assert _data_names(project) == []


def test_hard_link_is_removed_only_while_the_original_exists(project: Path, tmp_path: Path) -> None:
    original = tmp_path / "table.csv"
    original.write_text("id\n1\n", encoding="utf-8")
    link = project / "data" / "table-abcd1234"
    link.parent.mkdir()
    try:
        os.link(original, link)
    except OSError:
        pytest.skip("hard links are not supported here")

    assert datasets._unlink_dataset_from_project(project, DATASET_ID) == []
    assert original.is_file() and not link.exists()

    os.link(original, link)
    original.unlink()
    kept = datasets._unlink_dataset_from_project(project, DATASET_ID)
    assert (project / kept[0]).read_text(encoding="utf-8") == "id\n1\n"
