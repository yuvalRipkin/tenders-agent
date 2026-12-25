"""What every tool needs before it starts: the documents of the request, read."""

import asyncio
from pathlib import Path

from triage.contract import Document, PageToCheck, UnreadDocument
from triage.documents import ReadDocument, UnreadableError, read

# Each may use up to MAX_MEMORY (documents.py).
READ_AT_ONCE = 2


async def read_all(documents: list[Document], folder: Path) -> tuple[list[ReadDocument], list[UnreadDocument]]:
    places = asyncio.Semaphore(READ_AT_ONCE)

    async def read_one(document: Document) -> ReadDocument:
        async with places:
            return await read(document, folder)

    results = await asyncio.gather(*map(read_one, documents), return_exceptions=True)
    done: list[ReadDocument] = []
    unread: list[UnreadDocument] = []
    for document, result in zip(documents, results, strict=True):
        if isinstance(result, ReadDocument):
            done.append(result)
        elif isinstance(result, UnreadableError):
            unread.append(UnreadDocument(document_id=document.id, reason=str(result)))
        else:
            raise result
    return done, unread


def unread_pages(documents: list[ReadDocument]) -> list[PageToCheck]:
    """Pages and sections that hold something nobody read, such as scans."""
    return [d.to_check(p, p.problem) for d in documents for p in d.parts if p.problem]
