"""What every tool needs before it starts: the documents of the request, read."""

import asyncio
from pathlib import Path

from triage.contract import Document, UnreadDocument
from triage.documents import ReadDocument, UnreadableError, read


async def read_all(documents: list[Document], folder: Path) -> tuple[list[ReadDocument], list[UnreadDocument]]:
    results = await asyncio.gather(*(read(d, folder) for d in documents), return_exceptions=True)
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
