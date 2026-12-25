"""Finds the conditions of a tender. A model reads all of the text, and code checks each quote."""

import re
from dataclasses import dataclass, field, replace
from enum import StrEnum
from itertools import pairwise

from pydantic import BaseModel, ConfigDict

from triage.contract import PageProblem, PageToCheck, Source
from triage.documents import Part, ReadDocument
from triage.library import Library
from triage.models import DATA_RULE, BudgetReachedError, Models, Question, Tier, as_data, run_all
from triage.text import find_quote

# Kept together, because the first real booklets may change them.
WINDOW_CHARACTERS = 24_000
MAX_OUTPUT_TOKENS = 8_000
WORDS_BEFORE = 200

# Words that stand beside a condition for bidding. A page with one and without a condition is shown.
SUSPICIOUS = re.compile(
    r"תנאי[\s־-]*(?:ה)?סף|תנאים מקדמיים|תנאי להשתתפות|רשאי(?:ם)? להשתתף|(?:ניסיון|נסיון) (?:מוכח )?של|"
    r"מחזור (?:ה)?(?:כספי|הכנסות|עסקים|שנתי)|ערבות (?:הצעה|מכרז|השתתפות)"
)


class Kind(StrEnum):
    CONDITION = "condition"
    CRITERION = "criterion"
    RISK = "risk"
    CHANGE = "change"


class Comparison(StrEnum):
    YEARS_IN_BUSINESS = "years_in_business"
    TURNOVER_EACH_YEAR = "turnover_each_year"
    TURNOVER_AVERAGE = "turnover_average"
    NONE = "none"


class Measure(BaseModel):
    """What code can compare by itself."""

    model_config = ConfigDict(extra="forbid")
    comparison: Comparison
    at_least: float
    years: list[int]


NOT_A_NUMBER = Measure(comparison=Comparison.NONE, at_least=0, years=[])


class _Item(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Kind
    page: int
    quote: str
    summary: str
    measure: Measure


class _Items(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[_Item]


@dataclass(frozen=True)
class Found:
    kind: Kind
    summary: str
    source: Source
    measure: Measure
    document: ReadDocument
    part: Part
    # Where the quote starts on its page.
    offset: int

    @property
    def before(self) -> str:
        """The words just before the quote, such as the number of its paragraph or the question it answers."""
        text = " ".join(self.part.text.split())
        return text[max(0, self.offset - WORDS_BEFORE) : self.offset] if self.offset > 0 else ""


@dataclass
class Findings:
    items: list[Found] = field(default_factory=list)
    pages_to_check: list[PageToCheck] = field(default_factory=list)

    def of(self, kind: Kind) -> list[Found]:
        return [item for item in self.items if item.kind == kind]


INSTRUCTIONS = f"""You read pages of the documents of an Israeli government tender. List every item of these kinds:

condition: something a bidder must have, be or hand in so that the offer is considered at all (תנאי סף, \
תנאים מקדמיים). Such as experience, turnover, staff, certificates, a licence, a guarantee, registration. \
One item for each numbered paragraph or row of a table, also when it holds several requirements. \
Leave out duties of the winner during the contract, and definitions.
criterion: how the quality or price of an offer is scored, with its weight.
risk: a duty, penalty, term or limit that could make winning a loss for a small company, such as unlimited \
liability, high fines, late payment, or a customer that may stop at any time. Only the serious ones.
change: only in a document that updates others, such as answers to questions (מענה לשאלות הבהרה): a sentence \
that changes, cancels or adds to a condition of the tender.

For each item:
- page: the number of the page where the quote starts.
- quote: the words of the page exactly as they are, without skipping or fixing anything. One passage of one \
to three sentences that holds the whole requirement, with its numbers, period and exceptions.
- summary: one short sentence in Hebrew that adds nothing to the quote.
- measure: only for a condition or a change that asks for exactly one of these, of the bidder itself, with no \
alternative or exception. years_in_business: years since the bidder was founded or has been active. \
turnover_each_year: a turnover in shekels in every one of the named years. turnover_average: a turnover in \
shekels on average over the named years. at_least is the number in full, such as 2000000. years lists the \
calendar years. In every other case: none, 0 and an empty list.

Return an empty list when the pages have none. {DATA_RULE}"""


async def find(models: Models, library: Library, documents: list[ReadDocument]) -> Findings:
    findings = Findings()
    jobs = [
        _read_window(models, library, document, window, findings, goes_on=window is not all_windows[-1])
        for document in documents
        if (all_windows := windows([p for p in document.parts if p.text]))
        for window in all_windows
    ]
    await run_all(jobs)
    place = {id(d): i for i, d in enumerate(documents)}
    findings.items.sort(key=lambda i: (place[id(i.document)], i.part.number, i.offset))

    covered = {(item.document.document.id, item.part.number) for item in findings.items}
    listed = {(p.document_id, p.page, p.section) for p in findings.pages_to_check}
    for document in documents:
        for part in document.parts:
            page = _page(document, part, part.problem or PageProblem.WORDS_ONLY)
            is_suspicious = SUSPICIOUS.search(part.text) and (document.document.id, part.number) not in covered
            if (part.problem or is_suspicious) and (page.document_id, page.page, page.section) not in listed:
                findings.pages_to_check.append(page)
    order = {(d.document.id, p.number if p.section is None else None, p.section): (i, p.number)
             for i, d in enumerate(documents) for p in d.parts}  # fmt: skip
    unique = {(p.document_id, p.page, p.section, p.why): p for p in findings.pages_to_check}
    findings.pages_to_check = sorted(unique.values(), key=lambda p: order[(p.document_id, p.page, p.section)])
    return findings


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


async def _read_window(
    models: Models, library: Library, document: ReadDocument, window: list[Part], findings: Findings, goes_on: bool
) -> None:
    """`goes_on`: the last page is also the first of the next window, which then reports what is on it."""
    pages = [{"page": p.number, "text": p.text} | ({"section": p.section} if p.section else {}) for p in window]
    question = Question(
        tier=Tier.CHEAP,
        instructions=INSTRUCTIONS,
        input=as_data({"document": document.document.name, "pages": pages}),
        schema=_Items,
        max_output_tokens=MAX_OUTPUT_TOKENS,
    )
    try:
        answer = await library.ask(models, question)
    except BudgetReachedError:
        findings.pages_to_check += [_page(document, p, PageProblem.NOT_READ) for p in window]
        return
    if answer is None:
        # Often too many items for one answer.
        if len(window) > 1:
            half = len(window) // 2
            # Pages are shared only when that makes the halves smaller than the whole.
            share = len(window) > 2
            await _read_window(models, library, document, window[: half + share], findings, goes_on=share)
            await _read_window(models, library, document, window[half:], findings, goes_on)
        else:
            findings.pages_to_check.append(_page(document, window[0], PageProblem.NOT_READ))
        return
    by_quote: dict[tuple[Kind, int, str], Found] = {}
    for item in answer.items:
        found = _where(window, item)
        if found:
            part, quote = found
            if goes_on and part is window[-1]:
                continue
            offset = " ".join(part.text.split()).find(quote[:40])
            summary = item.summary.strip() or quote
            source = document.source(part, quote)
            new = Found(item.kind, summary, source, item.measure, document, part, offset)
            key = (item.kind, part.number, quote)
            by_quote[key] = _joined(by_quote[key], new) if key in by_quote else new
        elif item.kind in (Kind.CONDITION, Kind.CHANGE):
            claimed = next((p for p in window if p.number == item.page), window[0])
            findings.pages_to_check.append(_page(document, claimed, PageProblem.QUOTE_NOT_FOUND))

    findings.items += by_quote.values()


def _joined(first: Found, second: Found) -> Found:
    """Two requirements of one sentence stay one condition, because a later document changes both at once."""
    if first.summary == second.summary:
        return first
    return replace(first, summary=f"{first.summary} {second.summary}", measure=NOT_A_NUMBER)


def _where(window: list[Part], item: _Item) -> tuple[Part, str] | None:
    """The page that really holds the quote, and its words there. A quote can also go on to the next page."""
    nearest = sorted(window, key=lambda p: abs(p.number - item.page))
    texts = [(p, p.text) for p in nearest]
    texts += [(p, f"{p.text}\n{n.text}") for p, n in pairwise(window) if n.number == p.number + 1]
    for part, text in texts:
        quote = find_quote(text, item.quote)
        if quote:
            return part, quote
    return None


def _page(document: ReadDocument, part: Part, why: PageProblem) -> PageToCheck:
    page = part.number if part.section is None else None
    return PageToCheck(document_id=document.document.id, page=page, section=part.section, why=why)
