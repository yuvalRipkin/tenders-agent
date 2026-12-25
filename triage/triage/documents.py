"""Reads the text of a document, page by page for a PDF and section by section for a Word file.

A document is written by others, so it is read in a process of its own that has limited memory and time:
`python -m triage.documents <file>` prints the parts as JSON.
"""

import asyncio
import hashlib
import json
import re
import resource
import sys
import zipfile
from dataclasses import asdict, dataclass
from pathlib import Path
from xml.etree import ElementTree

import pypdfium2 as pdfium

from triage.contract import Document, PageProblem, Source
from triage.text import is_reversed

# Kept together, because the first real booklets may change them.
MAX_PAGES = 800
MAX_SECONDS = 90
MAX_MEMORY = 1_500_000_000
# A page with an image and less text than this is a scan with a printed header.
LEAST_TEXT_BESIDE_IMAGE = 100
LEAST_TEXT = 20
# A page without text that has more shapes than this may be text that was turned into drawings.
EMPTY_PAGE_SHAPES = 50
SECTION_CHARACTERS = 3_000
MAX_WORD_XML = 50_000_000


@dataclass(frozen=True)
class Part:
    """A page of a PDF, or a section of a Word file."""

    number: int
    text: str
    # The heading of a section. Null for a page.
    section: str | None = None
    problem: PageProblem | None = None


@dataclass(frozen=True)
class ReadDocument:
    document: Document
    # Of the bytes of the file, so that the same document is never paid for twice.
    fingerprint: str
    parts: list[Part]

    def source(self, part: Part, quote: str) -> Source:
        page = part.number if part.section is None else None
        return Source(document_id=self.document.id, quote=quote, page=page, section=part.section)


class UnreadableError(Exception):
    """The text of a document cannot be read. The message is for the person."""


def locate(folder: Path, file: str) -> Path:
    """The file of a request, which must be inside the folder of downloaded documents."""
    path = (folder / file).resolve()
    if not path.is_relative_to(folder.resolve()):
        raise UnreadableError("the file is outside the folder of documents")
    if not path.is_file():
        raise UnreadableError("the file is not here")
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
        raise UnreadableError("reading it took too long") from None
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if process.returncode != 0:
        raise UnreadableError("the file is damaged or too large")
    result = json.loads(output)
    if "error" in result:
        raise UnreadableError(result["error"])
    parts = [Part(**p | {"problem": PageProblem(p["problem"]) if p["problem"] else None}) for p in result["parts"]]
    fingerprint = hashlib.sha256(await asyncio.to_thread(path.read_bytes)).hexdigest()
    return ReadDocument(document, fingerprint, parts)


def read_parts(path: Path) -> list[Part]:
    match path.suffix.lower():
        case ".pdf":
            return _read_pdf(path)
        case ".docx":
            return _read_word(path)
        case other:
            raise UnreadableError(f"files of type {other or 'unknown'} are not read yet")


def _read_pdf(path: Path) -> list[Part]:
    """PDFium, because it is the one free reader tried that puts numbers in their place in a Hebrew line."""
    try:
        file = pdfium.PdfDocument(path)
    except pdfium.PdfiumError as error:
        raise UnreadableError("the file is damaged or needs a password") from error
    if len(file) > MAX_PAGES:
        raise UnreadableError(f"it has more than {MAX_PAGES} pages")
    parts = []
    for index in range(len(file)):
        try:
            page = file[index]
            text = _clean(page.get_textpage().get_text_range())
            problem = PageProblem.GARBLED if is_reversed(text) else _missing_text(page, text)
            page.close()
        except pdfium.PdfiumError:
            # One bad page must not hide the others.
            text, problem = "", PageProblem.NO_TEXT
        parts.append(Part(index + 1, "" if problem else text, None, problem))
    return parts


def _missing_text(page: pdfium.PdfPage, text: str) -> PageProblem | None:
    length = len(re.sub(r"\s", "", text))
    if length >= LEAST_TEXT_BESIDE_IMAGE:
        return None
    kinds = [item.type for item in page.get_objects(max_depth=3)]
    is_drawn = length < LEAST_TEXT and kinds.count(pdfium.raw.FPDF_PAGEOBJ_PATH) > EMPTY_PAGE_SHAPES
    return PageProblem.NO_TEXT if pdfium.raw.FPDF_PAGEOBJ_IMAGE in kinds or is_drawn else None


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _read_word(path: Path) -> list[Part]:
    """Word numbers its headings by itself, so those numbers are not in the text."""
    with zipfile.ZipFile(path) as archive:
        if archive.getinfo("word/document.xml").file_size > MAX_WORD_XML:
            raise UnreadableError("the text is too long")
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    parts: list[Part] = []
    heading, lines, continued = "תחילת המסמך", list[str](), 1

    def close() -> None:
        if lines:
            section = heading if continued == 1 else f"{heading} (המשך {continued})"
            parts.append(Part(len(parts) + 1, "\n".join(lines), section))
            lines.clear()

    for paragraph in root.iter(f"{_W}p"):
        text = _clean("".join(_word_text(paragraph)))
        if not text:
            continue
        style = paragraph.find(f"{_W}pPr/{_W}pStyle")
        name = "" if style is None else style.get(f"{_W}val", "")
        # Hebrew Word names the styles of headings by number only.
        if re.fullmatch(r"(?i)heading\d|[1-9]", name):
            close()
            heading, continued = text[:120], 1
        elif sum(map(len, lines)) > SECTION_CHARACTERS:
            close()
            continued += 1
        lines.append(text)
    close()
    return parts


def _word_text(paragraph: ElementTree.Element) -> list[str]:
    # Deleted text of a tracked change is in `delText`, which is left out.
    return [{f"{_W}t": e.text or "", f"{_W}tab": "\t", f"{_W}br": "\n"}.get(e.tag, "") for e in paragraph.iter()]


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
            raise UnreadableError("it has no text")
        print(json.dumps({"parts": [asdict(p) for p in parts]}))
    except UnreadableError as error:
        print(json.dumps({"error": str(error)}))


if __name__ == "__main__":
    main(sys.argv[1])
