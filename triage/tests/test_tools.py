import asyncio
from dataclasses import replace
from pathlib import Path

import pytest
from conftest import ANSWERS, BOOKLET, FIXTURES

from triage.contract import Document, PageProblem
from triage.documents import Part, ReadDocument
from triage.tools import read_all


def test_a_file_that_is_there_under_two_names_is_read_once_and_not_as_the_advertisement() -> None:
    copy = BOOKLET.model_copy(update={"id": "C3", "name": "מודעה לעיתונות בעברית"})
    for documents in ([copy, BOOKLET, ANSWERS], [BOOKLET, ANSWERS, copy]):
        read, unread = asyncio.run(read_all(documents, FIXTURES))
        assert [d.document.id for d in read] == ["A1", "B2"]
        assert unread == []


def test_a_file_under_two_names_keeps_the_date_it_was_first_there() -> None:
    dates = {"first": "2026-11-01T08:00:00.000Z", "again": "2026-12-15T08:00:00.000Z"}
    advertisement = BOOKLET.model_copy(update={"id": "C3", "name": "מודעה", "published_at": dates["first"]})
    booklet = BOOKLET.model_copy(update={"published_at": dates["again"]})
    [read], _ = asyncio.run(read_all([booklet, advertisement], FIXTURES))
    assert (read.document.id, read.document.published_at) == ("A1", dates["first"])


def read_as(id: str, text: str, name: str = "חוברת המכרז") -> ReadDocument:
    document = Document(id=id, name=name, file=f"{id}.pdf", published_at="2026-12-01T08:00:00.000Z")
    return ReadDocument(document, [Part(1, text)])


def test_two_scans_are_two_files_and_the_same_words_are_one(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    scan = [Part(1, "", problem=PageProblem.NO_TEXT)]
    files = {id: replace(read_as(id, ""), parts=scan) for id in ("S1", "S2", "S1again")}
    files |= {id: read_as(id, "מחזור של 1,500,000 שקלים") for id in ("T1", "T2")}
    for id in files:
        (tmp_path / f"{id}.pdf").write_text(id.removesuffix("again"))

    async def fake_read(document: Document, folder: Path) -> ReadDocument:
        return files[document.id]

    monkeypatch.setattr("triage.tools.read", fake_read)
    read, _ = asyncio.run(read_all([f.document for f in files.values()], tmp_path))
    assert [d.document.id for d in read] == ["S1", "S2", "T1"]


def test_a_translation_is_named_and_not_read_when_the_hebrew_one_is_there(monkeypatch: pytest.MonkeyPatch) -> None:
    files = {
        "H": read_as("H", "המציע רשום בישראל כדין משנת 2020, מחזור 1,500,000"),
        "E": read_as("E", "The bidder is registered since 2020, turnover 1,500,000"),
        "P": read_as("P", "Specification of the product, 4096 bits and 365 days"),
        "N": read_as("N", "ללא מספרים"),
        "S": read_as("S", "The system supports SaaS", "נספח למכרז"),
    }

    async def fake_read(document: Document, folder: Path) -> ReadDocument:
        return files[document.id]

    monkeypatch.setattr("triage.tools.read", fake_read)
    read, unread = asyncio.run(read_all([f.document for f in files.values()], FIXTURES))
    assert [d.document.id for d in read] == ["H", "P", "N", "S"]
    assert [d.document_id for d in unread] == ["E"]
    read, unread = asyncio.run(read_all([files["E"].document], FIXTURES))
    assert [d.document.id for d in read] == ["E"]
