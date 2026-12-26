"""What every tool needs before it starts: the documents of the request, read."""

import asyncio
import re
from dataclasses import replace
from itertools import groupby
from pathlib import Path

from triage.contract import Document, PageToCheck, UnreadDocument
from triage.documents import ReadDocument, UnreadableError, read

# Each may use up to MAX_MEMORY (documents.py).
READ_AT_ONCE = 2
# Of the numbers in a translation, how many the Hebrew version has too. On a real tender the translation had
# 82%, and other files of the same tender at most 40%.
SAME_NUMBERS = 0.6
# Of the runs of four words in one version of a file, how many the other has too. On real tenders, versions
# had 73% or more of the longer one, also a Word file and its PDF, and other files at most 31%.
SAME_WORDS = 0.6


async def read_all(documents: list[Document], folder: Path) -> tuple[list[ReadDocument], list[UnreadDocument]]:
    places = asyncio.Semaphore(READ_AT_ONCE)

    async def read_one(document: Document) -> ReadDocument:
        async with places:
            return await read(document, folder)

    results = await asyncio.gather(*map(read_one, documents), return_exceptions=True)
    done: dict[str | bytes, ReadDocument] = {}
    unread: list[UnreadDocument] = []
    for document, result in zip(documents, results, strict=True):
        if isinstance(result, ReadDocument):
            key = await _same_when(result, folder)
            first = done.get(key)
            done[key] = _one_of(first, result) if first else result
        elif isinstance(result, UnreadableError):
            unread.append(UnreadDocument(document_id=document.id, reason=str(result)))
        else:
            raise result
    documents_read, older = _newest_versions(list(done.values()))
    unread += [UnreadDocument(document_id=d.document.id, reason="גרסה אחרת של מסמך שנקרא") for d in older]
    # Its conditions would stand twice on the card. Conditions are quoted in Hebrew when they can be.
    translations = [d for d in documents_read if any(_is_translation(d, other) for other in documents_read)]
    unread += [UnreadDocument(document_id=d.document.id, reason="גרסה בשפה אחרת של מסמך שנקרא") for d in translations]
    return [d for d in documents_read if d not in translations], unread


async def _same_when(document: ReadDocument, folder: Path) -> str | bytes:
    """By the text, because a file can be there again with other bytes and the same words. Two scans have the
    same text too, which is none, so a file with something nobody read is the same only when its bytes are."""
    if any(part.problem for part in document.parts) or not _text(document).strip():
        return await asyncio.to_thread((folder / document.document.file).read_bytes)
    return _text(document)


def _one_of(a: ReadDocument, b: ReadDocument) -> ReadDocument:
    """One file under two names, such as the booklet and an advertisement: the better name, the first date."""
    best = min(a, b, key=lambda d: ("מודעה" in d.document.name, d.document.published_at or "9"))
    first = min(a.document.published_at or "9", b.document.published_at or "9")
    published = None if first == "9" else first
    return replace(best, document=best.document.model_copy(update={"published_at": published}))


def _newest_versions(documents: list[ReadDocument]) -> tuple[list[ReadDocument], list[ReadDocument]]:
    """The newest version of each file, and the others. A tender can hold its booklet again after each round of
    answers, and every version would be paid for and repeat each condition, also those that were changed."""

    def published(d: ReadDocument) -> tuple[str, bool]:
        # Of two with one date, the PDF, because its pages have numbers.
        return d.document.published_at or "", d.pages_have_numbers

    words = {d.document.id: _runs_of_words(d) for d in documents}
    newest: list[ReadDocument] = []
    older: list[ReadDocument] = []
    for _, same_time in groupby(sorted(documents, key=published, reverse=True), key=published):
        together = list(same_time)
        pairs = [(_share_of_words(words[a.document.id], words[b.document.id]), a, b) for a in newest for b in together]
        replaced: list[ReadDocument] = []
        by: list[ReadDocument] = []
        # Files published together, such as the booklets of two parts of a tender, can be nearly the same and
        # are not versions of each other. So a newer file replaces only the one that is most like it.
        for share, a, b in sorted(pairs, key=lambda pair: pair[0], reverse=True):
            if share > SAME_WORDS and a not in by and b not in replaced:
                by.append(a)
                replaced.append(b)
        older += replaced
        newest += [d for d in together if d not in replaced]
    return [d for d in documents if d in newest], older


def _runs_of_words(document: ReadDocument) -> set[str]:
    words = re.findall(r"\w+", _text(document))
    return {" ".join(words[i : i + 4]) for i in range(len(words) - 3)}


def _share_of_words(a: set[str], b: set[str]) -> float:
    return len(a & b) / max(len(a), len(b), 1)


def _is_translation(document: ReadDocument, other: ReadDocument) -> bool:
    """The same document in Hebrew is there too: the same name and date, about as long, and the same numbers."""
    a, b = document.document, other.document
    if a.name != b.name or a.published_at is None or a.published_at != b.published_at:
        return False
    fewer, more = sorted((len(document.parts), len(other.parts)))
    if fewer <= 0.7 * more or _share("A-Za-z", document) < 0.8 or _share("א-ת", other) < 0.6:
        return False
    numbers, others = (set(re.findall(r"\d{2,}", _text(d))) for d in (document, other))
    return bool(numbers) and len(numbers & others) > SAME_NUMBERS * len(numbers)


def _text(document: ReadDocument) -> str:
    return "\n".join(part.text for part in document.parts)


def _share(alphabet: str, document: ReadDocument) -> float:
    letters = [c for c in _text(document) if c.isalpha()]
    return len(re.findall(f"[{alphabet}]", _text(document))) / len(letters) if letters else 0


def unread_pages(documents: list[ReadDocument]) -> list[PageToCheck]:
    """Pages and sections that hold something nobody read, such as scans."""
    return [d.to_check(p, p.problem) for d in documents for p in d.parts if p.problem]
