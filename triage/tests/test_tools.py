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


def test_only_the_newest_version_of_a_booklet_is_read(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    text = " ".join(f"תנאי{n} של המכרז" for n in range(40))
    files = {
        "OLD": read_as("OLD", f"{text} היקף של 2,000,000 שקלים"),
        "NEW": read_as("NEW", f"{text} היקף של 500,000 שקלים", "מענה לשאלות הבהרה"),
        "WORD": read_as("WORD", f"{text} היקף של 500,000 שקלים חדשים"),
        # All of it is in the booklet too, but it is only a part of it.
        "PART": read_as("PART", " ".join(text.split()[:30]), "מודעה"),
    }
    files["OLD"] = replace(
        files["OLD"], document=files["OLD"].document.model_copy(update={"published_at": "2026-11-01"})
    )
    files["WORD"] = replace(files["WORD"], parts=[replace(files["WORD"].parts[0], section="תנאי סף")])

    async def fake_read(document: Document, folder: Path) -> ReadDocument:
        return files[document.id]

    monkeypatch.setattr("triage.tools.read", fake_read)
    read, unread = asyncio.run(read_all([f.document for f in files.values()], tmp_path))
    assert [d.document.id for d in read] == ["NEW", "PART"]
    assert {d.document_id for d in unread} == {"OLD", "WORD"}


def test_booklets_of_two_parts_are_both_read_and_only_the_one_that_was_updated_is_replaced(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    text = " ".join(f"תנאי{n} של המכרז" for n in range(40))
    files = {
        "A": read_as("A", f"{text} חלק א מחזור של 5,000,000 שקלים"),
        "B": read_as("B", f"{text} חלק ב מחזור של 9,000,000 שקלים"),
        "A2": read_as("A2", f"{text} חלק א מחזור של 4,000,000 שקלים"),
    }
    later = files["A2"].document.model_copy(update={"published_at": "2026-12-20T08:00:00.000Z"})
    files["A2"] = replace(files["A2"], document=later)

    async def fake_read(document: Document, folder: Path) -> ReadDocument:
        return files[document.id]

    monkeypatch.setattr("triage.tools.read", fake_read)
    read, unread = asyncio.run(read_all([files["A"].document, files["B"].document], tmp_path))
    assert ([d.document.id for d in read], unread) == (["A", "B"], [])
    read, unread = asyncio.run(read_all([f.document for f in files.values()], tmp_path))
    assert ([d.document.id for d in read], [d.document_id for d in unread]) == (["B", "A2"], ["A"])
