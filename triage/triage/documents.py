"""Reads the text of a document, page by page for a PDF and section by section for a Word file.

A document is written by others, so it is read in a process of its own that has limited memory and time:
`python -m triage.documents <file>` prints the parts as JSON.
"""

import asyncio
import json
import re
import resource
import sys
import zipfile
from dataclasses import asdict, dataclass
from pathlib import Path
from xml.etree import ElementTree

import pypdfium2 as pdfium

from triage.contract import Document, PageProblem, PageToCheck, Source
from triage.text import has_broken_letters, is_reversed, repair_letters

# Kept together, because the first real booklets may change them.
MAX_PAGES = 800
MAX_SECONDS = 90
# Two are read at a time (tools.py), and compose.yaml gives the container 2 GB.
MAX_MEMORY = 800_000_000
# A page with an image and less text than this is a scan with a printed header.
LEAST_TEXT_BESIDE_IMAGE = 100
LEAST_TEXT = 20
# A page without text that has more shapes than this may be text that was turned into drawings.
EMPTY_PAGE_SHAPES = 50
# An image of this share of a page can hold text beside the text of the page. A larger one is a background.
PICTURE_SHARE = (0.2, 0.85)
# Some real files keep whole clauses as one image for each line, between lines of text. The least share of
# the page's width, the heights in points, and how many times wider than high such an image is.
LINE_WIDTH, LINE_HEIGHT, LINE_SHAPE = 0.15, (5, 25), 5
SECTION_CHARACTERS = 3_000
MAX_WORD_XML = 50_000_000
LONGEST_HEADING = 120
HEADINGS_WITHOUT_NAMES = {f"{word}{n}": False for word in ("", "Heading") for n in range(1, 10)}


@dataclass(frozen=True)
class Part:
    """A page of a PDF, or a section of a Word file."""

    number: int
    text: str
    # The heading of a section. Null for a page.
    section: str | None = None
    # With a picture there can be text too. With any other problem there is none.
    problem: PageProblem | None = None


@dataclass(frozen=True)
class ReadDocument:
    document: Document
    parts: list[Part]

    @property
    def pages_have_numbers(self) -> bool:
        """True for a PDF. A Word file has sections."""
        return all(part.section is None for part in self.parts)

    def source(self, part: Part, quote: str) -> Source:
        page = part.number if part.section is None else None
        return Source(document_id=self.document.id, quote=quote, page=page, section=part.section)

    def to_check(self, part: Part, why: PageProblem) -> PageToCheck:
        page = part.number if part.section is None else None
        return PageToCheck(document_id=self.document.id, page=page, section=part.section, why=why)


class UnreadableError(Exception):
    """The text of a document cannot be read. The message is for the person."""


def locate(folder: Path, file: str) -> Path:
    """The file of a request, which must be inside the folder of downloaded documents."""
    path = (folder / file).resolve()
    if not path.is_relative_to(folder.resolve()):
        raise UnreadableError("הקובץ מחוץ לתיקיית המסמכים")
    if not path.is_file():
        raise UnreadableError("הקובץ לא נמצא כאן")
    return path


async def read(document: Document, folder: Path) -> ReadDocument:
    path = locate(folder, document.file)
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "triage.documents", str(path),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        # The key of the model provider is not for a process that reads files of others.
        env={"PYTHONPATH": str(Path(__file__).parent.parent)},
    )  # fmt: skip
    try:
        output, _ = await asyncio.wait_for(process.communicate(), MAX_SECONDS)
    except TimeoutError:
        raise UnreadableError("הקריאה ארכה יותר מדי זמן") from None
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if process.returncode != 0:
        raise UnreadableError("הקובץ פגום או גדול מדי")
    result = json.loads(output)
    if "error" in result:
        raise UnreadableError(result["error"])
    parts = [Part(**p | {"problem": PageProblem(p["problem"]) if p["problem"] else None}) for p in result["parts"]]
    return ReadDocument(document, parts)


def read_parts(path: Path) -> list[Part]:
    match path.suffix.lower():
        case ".pdf":
            return _read_pdf(path)
        case ".docx":
            return _read_word(path)
        case other:
            raise UnreadableError(f"עוד לא קוראים קבצים מסוג {other or 'לא ידוע'}")


def _read_pdf(path: Path) -> list[Part]:
    """PDFium, because it is the one free reader tried that puts numbers in their place in a Hebrew line."""
    try:
        file = pdfium.PdfDocument(path)
    except pdfium.PdfiumError as error:
        raise UnreadableError("הקובץ פגום או דורש סיסמה") from error
    if len(file) > MAX_PAGES:
        raise UnreadableError(f"יש בו יותר מ-{MAX_PAGES} עמודים")
    parts = []
    for index in range(len(file)):
        try:
            page = file[index]
            text = repair_letters(_clean(page.get_textpage().get_text_range()))
            is_garbled = is_reversed(text) or has_broken_letters(text)
            problem = PageProblem.GARBLED if is_garbled else _missing_text(page, text)
            page.close()
        except pdfium.PdfiumError:
            # One bad page must not hide the others.
            text, problem = "", PageProblem.NO_TEXT
        is_usable = problem in (None, PageProblem.PICTURE)
        parts.append(Part(index + 1, text if is_usable else "", None, problem))
    return parts


def _missing_text(page: pdfium.PdfPage, text: str) -> PageProblem | None:
    length = len(re.sub(r"\s", "", text))
    items = list(page.get_objects(max_depth=3))
    if length >= LEAST_TEXT_BESIDE_IMAGE:
        images = [item.get_bounds() for item in items if item.type == pdfium.raw.FPDF_PAGEOBJ_IMAGE]
        sizes = [(right - left, top - bottom) for left, bottom, right, top in images]
        return PageProblem.PICTURE if any(_may_hold_text(*size, *page.get_size()) for size in sizes) else None
    kinds = [item.type for item in items]
    is_drawn = length < LEAST_TEXT and kinds.count(pdfium.raw.FPDF_PAGEOBJ_PATH) > EMPTY_PAGE_SHAPES
    return PageProblem.NO_TEXT if pdfium.raw.FPDF_PAGEOBJ_IMAGE in kinds or is_drawn else None


def _may_hold_text(width: float, height: float, page_width: float, page_height: float) -> bool:
    low, high = PICTURE_SHARE
    if low < width * height / (page_width * page_height) < high:
        return True
    lowest, highest = LINE_HEIGHT
    return width > LINE_WIDTH * page_width and lowest < height < highest and width > LINE_SHAPE * height


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _read_word(path: Path) -> list[Part]:
    """Word numbers its headings by itself, so those numbers are not in the text."""
    with zipfile.ZipFile(path) as archive:
        if archive.getinfo("word/document.xml").file_size > MAX_WORD_XML:
            raise UnreadableError("הטקסט ארוך מדי")
        root = ElementTree.fromstring(archive.read("word/document.xml"))
        headings = _heading_styles(archive)
        notes = [_notes(archive, name) for name in ("word/footnotes.xml", "word/endnotes.xml")]
    parts: list[Part] = []
    heading, lines, continued, has_picture = "תחילת המסמך", list[str](), 1, False

    def close() -> None:
        nonlocal has_picture
        if lines or has_picture:
            section = heading if continued == 1 else f"{heading} (המשך {continued})"
            problem = PageProblem.PICTURE if has_picture else None
            parts.append(Part(len(parts) + 1, "\n".join(lines), section, problem))
            lines.clear()
            has_picture = False

    for paragraph in root.iter(f"{_W}p"):
        text = _clean("".join(_word_text(paragraph)))
        if not text:
            has_picture = has_picture or _has_picture(paragraph)
            continue
        style = paragraph.find(f"{_W}pPr/{_W}pStyle")
        name = "" if style is None else style.get(f"{_W}val", "")
        if name in headings and (len(text) <= LONGEST_HEADING or not headings[name]):
            close()
            heading, continued = text[:LONGEST_HEADING], 1
        elif sum(map(len, lines)) > SECTION_CHARACTERS:
            close()
            continued += 1
        lines.append(text)
        has_picture = has_picture or _has_picture(paragraph)
    close()
    text = "\n".join(filter(None, notes))
    return [*parts, Part(len(parts) + 1, text, "הערות שוליים")] if text else parts


def _heading_styles(archive: zipfile.ZipFile) -> dict[str, bool]:
    """The styles that start a chapter, and whether whole paragraphs have that style too.

    Word's own, which Hebrew Word names by number only, and "1 - כותרת" of the template of government tenders.
    That template also has a style "3" for a plain paragraph, so the name decides and not the number.
    """
    if "word/styles.xml" not in archive.namelist():
        return HEADINGS_WITHOUT_NAMES
    if archive.getinfo("word/styles.xml").file_size > MAX_WORD_XML:
        raise UnreadableError("הטקסט ארוך מדי")
    found: dict[str, bool] = {}
    for style in ElementTree.fromstring(archive.read("word/styles.xml")).iter(f"{_W}style"):
        name = style.find(f"{_W}name")
        text = "" if name is None else name.get(f"{_W}val", "")
        if re.fullmatch(r"(?i)heading [1-9]|כותרת [1-9]|1 ?[-.] ?כותרת", text):
            found[style.get(f"{_W}styleId", "")] = text.startswith("1")
    return found


def _notes(archive: zipfile.ZipFile, name: str) -> str:
    """Footnotes are kept in a file of their own, and can hold an exception to a condition."""
    if name not in archive.namelist():
        return ""
    if archive.getinfo(name).file_size > MAX_WORD_XML:
        raise UnreadableError("הטקסט ארוך מדי")
    paragraphs = ElementTree.fromstring(archive.read(name)).iter(f"{_W}p")
    return "\n".join(filter(None, (_clean("".join(_word_text(p))) for p in paragraphs)))


def _has_picture(paragraph: ElementTree.Element) -> bool:
    return any(e.tag.rpartition("}")[2] in ("blip", "imagedata", "OLEObject") for e in paragraph.iter())


def _word_text(paragraph: ElementTree.Element) -> list[str]:
    # Deleted text of a tracked change is in `delText`, which is left out.
    return [
        {f"{_W}t": e.text or "", f"{_W}tab": "\t", f"{_W}br": "\n", f"{_W}cr": "\n", f"{_W}noBreakHyphen": "-"}.get(
            e.tag, ""
        )
        for e in paragraph.iter()
    ]


def _clean(text: str) -> str:
    # Broken characters would fail later, when the text is saved.
    text = text.encode("utf-8", "ignore").decode().replace("\x00", "")
    return re.sub(r"[ \t\xa0]+", " ", text.replace("\r\n", "\n")).strip()


def main(file: str) -> None:
    resource.setrlimit(resource.RLIMIT_AS, (MAX_MEMORY, MAX_MEMORY))
    resource.setrlimit(resource.RLIMIT_CPU, (MAX_SECONDS, MAX_SECONDS))
    try:
        parts = read_parts(Path(file))
        if not parts:
            raise UnreadableError("אין בו טקסט")
        print(json.dumps({"parts": [asdict(p) for p in parts]}))
    except UnreadableError as error:
        print(json.dumps({"error": str(error)}))


if __name__ == "__main__":
    main(sys.argv[1])
