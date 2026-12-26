import asyncio
import zipfile
from pathlib import Path

import pytest
from conftest import BOOKLET, FIXTURES

from triage.contract import Document, PageProblem
from triage.documents import UnreadableError, read


def read_file(file: str, folder: Path = FIXTURES) -> object:
    return asyncio.run(read(Document(id="X", name="x", file=file, published_at=None), folder))


def test_reads_a_hebrew_pdf_page_by_page_and_keeps_numbers_in_place() -> None:
    parts = asyncio.run(read(BOOKLET, FIXTURES)).parts
    assert [p.number for p in parts] == [1, 2, 3, 4, 5, 6, 7, 8]
    assert "המציע פעיל בתחום פיתוח התוכנה במשך 5 שנים לפחות." in parts[2].text
    assert "ועד 60 חודשים בסך הכול" in parts[1].text
    assert "מחיר ההצעה 40%" in parts[4].text


def test_a_scanned_page_is_a_problem_and_not_an_empty_page() -> None:
    parts = asyncio.run(read(BOOKLET, FIXTURES)).parts
    assert [(p.number, p.problem) for p in parts if p.problem] == [(6, PageProblem.NO_TEXT)]


def test_a_clause_that_is_an_image_of_a_line_is_not_missed() -> None:
    [part] = asyncio.run(read(Document(id="L", name="x", file="lines.pdf", published_at=None), FIXTURES)).parts
    assert "המזמין רשאי לבטל" in part.text
    assert "ניהול פנקסים" not in part.text
    assert part.problem is PageProblem.PICTURE


W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def test_reads_a_word_file_by_its_headings(tmp_path: Path) -> None:
    body = (
        "<w:p><w:r><w:t>פתיחה</w:t></w:r></w:p>"
        '<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>תנאי </w:t></w:r><w:r><w:t>סף</w:t></w:r></w:p>'
        "<w:p><w:r><w:t>ניסיון של חמש שנים</w:t></w:r><w:del><w:r><w:delText>נמחק</w:delText></w:r></w:del></w:p>"
    )
    with zipfile.ZipFile(tmp_path / "a.docx", "w") as archive:
        archive.writestr("word/document.xml", f"<w:document {W}><w:body>{body}</w:body></w:document>")
    result = asyncio.run(read(Document(id="X", name="x", file="a.docx", published_at=None), tmp_path))
    assert [(p.section, p.text) for p in result.parts] == [
        ("תחילת המסמך", "פתיחה"),
        ("תנאי סף", "תנאי סף\nניסיון של חמש שנים"),
    ]
    source = result.source(result.parts[1], "ניסיון של חמש שנים")
    assert (source.page, source.section) == (None, "תנאי סף")


def test_a_word_file_keeps_hyphens_and_footnotes_and_names_pictures(tmp_path: Path) -> None:
    body = (
        "<w:p><w:r><w:t>ניסיון של 3</w:t><w:noBreakHyphen/><w:t>5 שנים</w:t></w:r></w:p>"
        '<w:p><w:r><w:drawing><a:blip xmlns:a="urn:a"/></w:drawing></w:r></w:p>'
    )
    with zipfile.ZipFile(tmp_path / "a.docx", "w") as archive:
        archive.writestr("word/document.xml", f"<w:document {W}><w:body>{body}</w:body></w:document>")
        note = "<w:footnote><w:p><w:r><w:t>למעט עמותות</w:t></w:r></w:p></w:footnote>"
        archive.writestr("word/footnotes.xml", f"<w:footnotes {W}>{note}</w:footnotes>")
    result = asyncio.run(read(Document(id="X", name="x", file="a.docx", published_at=None), tmp_path))
    assert [(p.text, p.section, p.problem) for p in result.parts] == [
        ("ניסיון של 3-5 שנים", "תחילת המסמך", PageProblem.PICTURE),
        ("למעט עמותות", "הערות שוליים", None),
    ]


@pytest.mark.parametrize("file", ["../conftest.py", "/etc/passwd", "missing.pdf", "booklet.html"])
def test_refuses_files_outside_the_folder_missing_or_of_other_types(file: str) -> None:
    with pytest.raises(UnreadableError):
        read_file(file)


def test_a_damaged_file_is_unreadable_and_does_not_stop_the_service(tmp_path: Path) -> None:
    (tmp_path / "bad.pdf").write_bytes(b"%PDF-1.7 nothing")
    (tmp_path / "bad.docx").write_bytes(b"PK\x03\x04 nothing")
    for file in ("bad.pdf", "bad.docx"):
        with pytest.raises(UnreadableError, match="פגום"):
            read_file(file, tmp_path)
