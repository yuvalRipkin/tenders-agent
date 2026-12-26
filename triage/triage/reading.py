"""Reads all of the text of a tender with the cheap model, in windows of pages. Code finds each quote in them.

All of it, and not only what a search finds, because a missed condition or date is the worst mistake.
"""

from collections.abc import Callable
from dataclasses import dataclass
from itertools import pairwise

from pydantic import BaseModel

from triage.contract import PageProblem, PageToCheck, Source
from triage.documents import Part, ReadDocument
from triage.library import Library
from triage.models import BudgetReachedError, Models, Question, Tier, as_data, run_all
from triage.text import find_quote

# May change after more real booklets.
WINDOW_CHARACTERS = 24_000
MAX_OUTPUT_TOKENS = 8_000


@dataclass(frozen=True)
class Place:
    """Where code found a quote."""

    source: Source
    document: ReadDocument
    part: Part
    # Where the quote starts on its page.
    offset: int


@dataclass(frozen=True)
class Window:
    document: ReadDocument
    parts: list[Part]
    # The last page is also the first of the next window, which then reports what is on it.
    goes_on: bool

    def find(self, page: int, quote: str) -> Place | None:
        """The page that really holds the quote, and its words there. A quote can also go on to the next page."""
        nearest = sorted(self.parts, key=lambda p: abs(p.number - page))
        texts = [(p, p.text) for p in nearest]
        texts += [(p, f"{p.text}\n{n.text}") for p, n in pairwise(self.parts) if n.number == p.number + 1]
        for part, text in texts:
            found = find_quote(text, quote)
            if found:
                offset = " ".join(part.text.split()).find(found[:40])
                return Place(self.document.source(part, found), self.document, part, offset)
        return None

    def is_left_to_next(self, place: Place) -> bool:
        return self.goes_on and place.part is self.parts[-1]

    def not_found(self, page: int) -> PageToCheck:
        """For a claim whose quote is not in the pages."""
        claimed = next((p for p in self.parts if p.number == page), self.parts[0])
        return self.document.to_check(claimed, PageProblem.QUOTE_NOT_FOUND)


@dataclass(frozen=True)
class Reader[T: BaseModel]:
    """What a tool looks for in the pages."""

    instructions: str
    schema: type[T]
    # Gets each answer, and the pages it is about.
    take: Callable[[T, Window], None]

    async def read(self, models: Models, library: Library, documents: list[ReadDocument]) -> list[PageToCheck]:
        """Returns the pages that got no usable answer."""
        unread: list[PageToCheck] = []
        jobs = [
            self._read_window(models, library, Window(document, parts, parts is not all_parts[-1]), unread)
            for document in documents
            if (all_parts := windows([p for p in document.parts if p.text]))
            for parts in all_parts
        ]
        await run_all(jobs)
        return unread

    async def _read_window(self, models: Models, library: Library, window: Window, unread: list[PageToCheck]) -> None:
        document, parts = window.document, window.parts
        pages = [{"page": p.number, "text": p.text} | ({"section": p.section} if p.section else {}) for p in parts]
        question = Question(
            tier=Tier.CHEAP,
            instructions=self.instructions,
            input=as_data({"document": document.document.name, "pages": pages}),
            schema=self.schema,
            max_output_tokens=MAX_OUTPUT_TOKENS,
        )
        try:
            answer = await library.ask(models, question)
        except BudgetReachedError:
            unread += [document.to_check(p, PageProblem.NOT_READ) for p in parts]
            return
        if answer is not None:
            self.take(answer, window)
        elif len(parts) > 1:
            # Often too many items for one answer. Pages are shared only when that makes the halves smaller.
            half, share = len(parts) // 2, len(parts) > 2
            await self._read_window(models, library, Window(document, parts[: half + share], share), unread)
            await self._read_window(models, library, Window(document, parts[half:], window.goes_on), unread)
        else:
            unread.append(document.to_check(parts[0], PageProblem.NOT_READ))


def windows(parts: list[Part]) -> list[list[Part]]:
    """Groups of pages. Each starts with the last page of the one before, so nothing is cut at an edge."""
    result: list[list[Part]] = []
    window: list[Part] = []
    for part in parts:
        if window and sum(len(p.text) for p in window) + len(part.text) > WINDOW_CHARACTERS:
            result.append(window)
            window = [window[-1]]
        window.append(part)
    return [*result, window] if window else result


def pages_to_check(
    documents: list[ReadDocument], listed: list[PageToCheck], is_suspicious: Callable[[ReadDocument, Part], bool]
) -> list[PageToCheck]:
    """Those listed, with pages that nobody could read and those with words that promise more than was found."""
    pages = list(listed)
    known = {(p.document_id, p.page, p.section) for p in listed}
    for document in documents:
        for part in document.parts:
            page = document.to_check(part, part.problem or PageProblem.WORDS_ONLY)
            is_new = (page.document_id, page.page, page.section) not in known
            if is_new and (part.problem or is_suspicious(document, part)):
                pages.append(page)
    order = {(d.document.id, p.number if p.section is None else None, p.section): (i, p.number)
             for i, d in enumerate(documents) for p in d.parts}  # fmt: skip
    unique = {(p.document_id, p.page, p.section, p.why): p for p in pages}
    return sorted(unique.values(), key=lambda p: order[(p.document_id, p.page, p.section)])
