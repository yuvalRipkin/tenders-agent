"""Finds the conditions of a tender. A model reads all of the text, and code checks each quote."""

import re
from dataclasses import dataclass, field, replace
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from triage.contract import PageToCheck, Source
from triage.documents import Part, ReadDocument
from triage.library import Library
from triage.models import DATA_RULE, Models
from triage.reading import Reader, Window, pages_to_check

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
תנאים מקדמיים). Such as experience, turnover, staff, certificates, a licence, a guarantee, registration, or a \
minimum quality score below which an offer is disqualified or does not go on. \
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

    def take(answer: _Items, window: Window) -> None:
        by_quote: dict[tuple[Kind, int, str], Found] = {}
        for item in answer.items:
            place = window.find(item.page, item.quote)
            if place is None:
                if item.kind in (Kind.CONDITION, Kind.CHANGE):
                    findings.pages_to_check.append(window.not_found(item.page))
            elif not window.is_left_to_next(place):
                quote = place.source.quote
                summary = item.summary.strip() or quote
                new = Found(item.kind, summary, place.source, item.measure, place.document, place.part, place.offset)
                key = (item.kind, place.part.number, quote)
                by_quote[key] = _joined(by_quote[key], new) if key in by_quote else new
        findings.items += by_quote.values()

    findings.pages_to_check += await Reader(INSTRUCTIONS, _Items, take).read(models, library, documents)
    order = {id(d): i for i, d in enumerate(documents)}
    findings.items.sort(key=lambda i: (order[id(i.document)], i.part.number, i.offset))

    covered = {(item.document.document.id, item.part.number) for item in findings.items}
    findings.pages_to_check = pages_to_check(
        documents,
        findings.pages_to_check,
        lambda d, p: bool(SUSPICIOUS.search(p.text)) and (d.document.id, p.number) not in covered,
    )
    return findings


def _joined(first: Found, second: Found) -> Found:
    """Two requirements of one sentence stay one condition, because a later document changes both at once."""
    if first.summary == second.summary:
        return first
    return replace(first, summary=f"{first.summary} {second.summary}", measure=NOT_A_NUMBER)
