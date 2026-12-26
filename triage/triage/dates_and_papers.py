"""Dates and papers: every date of a tender and every paper to hand in, each with its quote."""

import re
from datetime import date
from enum import StrEnum
from pathlib import Path

from pydantic import BaseModel, ConfigDict

from triage import changes
from triage.changes import Current
from triage.conditions import NOT_A_NUMBER, Found, Kind
from triage.contract import (
    DateKind,
    DatesAndPapers,
    DatesAndPapersRequest,
    PageToCheck,
    Paper,
    PaperStage,
    Point,
)
from triage.dates import Claim, Deadline, FoundDate, Period, in_order, names_another_date, read_date
from triage.documents import ReadDocument
from triage.library import Library
from triage.models import DATA_RULE, BudgetReachedError, Models, ProviderError, Question, Tier, as_data
from triage.reading import Place, Reader, Window, pages_to_check
from triage.tidy import amounts
from triage.tools import read_all

MAX_OUTPUT_TOKENS = 5_000
# Words that ask for a paper. A page with one and without a paper is shown.
ASKS_FOR_A_PAPER = re.compile(r"(?<![א-ת])ו?(?:לצרף|יצרף|תצרף|יצרפו|יצורף|תצורף|יצורפו|בצירוף|צירוף)(?![א-ת])")


class _Date(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: DateKind
    page: int
    quote: str
    summary: str
    day: str | None
    time: str | None
    after_submission: Period | None


class _Paper(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page: int
    quote: str
    name: str
    stage: PaperStage


class _About(StrEnum):
    PAPER = "paper"
    DATE = "date"


class _Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    about: _About
    page: int
    quote: str
    summary: str


class _DatesAndPapers(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dates: list[_Date]
    papers: list[_Paper]
    changes: list[_Change]


class _Repeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    number: int
    # An earlier entry that is the same paper.
    same_as: int


class _Repeats(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repeats: list[_Repeat]


INSTRUCTIONS = f"""You read pages of the documents of an Israeli government tender, for a company that prepares an \
offer. List every date it has to know, and every paper it has to hand in.

dates: one item for each date or period of the tender process. A row of a table of dates is one item. kind is one of:
- questions: the last date for sending questions
- answers: when the answers to the questions are published
- conference: a meeting or tour for bidders
- opening: from when offers can be handed in
- submission: the last date for handing in offers
- offer_validity: until when, or how long, the offer binds the bidder
- guarantee_validity: until when, or how long, the guarantee of the offer (ערבות הצעה, ערבות מכרז) is in force. Not \
the guarantee that the winner gives for the contract (ערבות ביצוע)
- other: another date of the process, such as registration for the conference, an interview, a demonstration or \
the planned start of the work
Leave out the right to extend a period, periods of experience or turnover, \
dates of laws, decisions and letters, dates that a form leaves empty, \
and times during the contract.
day: the date as YYYY-MM-DD, only when the quote states it in full. time: as HH:MM, only when the quote states it. \
after_submission: only when the quote gives a period that starts at the last date for handing in offers, such as 90 \
days: its count and unit. unit is other for work days. Otherwise null.

papers: one item for each document that a bidder attaches, fills in, signs or uploads: forms and annexes, \
declarations, certificates and approvals, licences, a guarantee, CVs, references, reports, plans and the price offer. \
name is its name in Hebrew, in a few words, with the number of its annex when it has one, and with "אם" and the case \
when only some bidders need it. A form that starts on these pages is an item too, with its title as the quote. \
stage is one of:
- offer: handed in with the offer, and when you are not sure
- on_request: only if the customer asks for it later, before it chooses
- winner: only from the winner, such as a signed contract, a guarantee for the contract or a certificate of insurance
Leave out papers that the customer writes, and reports during the contract.

changes: only in a document that updates others, such as answers to questions (מענה לשאלות הבהרה): a sentence \
that changes what an earlier document says. A refused request changes nothing. about is one of:
- paper: it adds, changes or cancels a paper to hand in. Such a sentence is not in papers
- date: it cancels a date or an event, or moves it without giving the new date in full. A new date is in dates instead

For each item:
- page: the number of the page where the quote starts.
- quote: the words of the page exactly as they are, without skipping or fixing anything. One passage, as short as \
it can be with what the item says: what the date is for and the date itself, or the words that ask for the paper.
- summary: one short sentence in Hebrew that adds nothing to the quote.

Return empty lists when the pages have none. {DATA_RULE}"""

REPEATS = f"""You get the papers that a bidder has to hand in, as they were found in the documents of one Israeli \
government tender, in the order of the documents. The same paper is often named in several places: the chapter of \
conditions, a list of what to attach, the offer form, and the form itself.

List every entry that is the same paper as an EARLIER one, with the number of the first entry of that paper. \
Compare which paper is handed in, not the words. Two papers are not the same when a different body gives them, \
when they are about different people or subjects, or when only one of them is for some bidders. When you are not \
sure, leave it out. {DATA_RULE}"""


async def list_dates_and_papers(
    request: DatesAndPapersRequest, models: Models, library: Library, folder: Path
) -> DatesAndPapers:
    documents, unread = await read_all(request.documents, folder)
    day = request.deadline_date
    deadline = Deadline(date.fromisoformat(day), request.deadline_time) if day else None
    found = await _find(models, library, documents, deadline)
    papers, also_at = await _once(models, library, found.papers)
    current, unmatched = await changes.apply(models, library, papers, found.changes, also_at)
    return DatesAndPapers(
        dates=[d.message() for d in in_order(found.dates, deadline)],
        papers=[_paper(c, found.stages, also_at) for c in current],
        unmatched_changes=[Point(text=c.summary, source=c.source) for c in (*found.date_changes, *unmatched)],
        pages_to_check=found.pages_to_check,
        unread_documents=unread,
        pages=sum(len(d.parts) for d in documents),
        cost_usd=models.budget.spent_usd,
    )


class _FoundAll:
    def __init__(self) -> None:
        self.dates: list[FoundDate] = []
        self.papers: list[Found] = []
        # By the identity of each paper.
        self.stages: dict[int, PaperStage] = {}
        self.changes: list[Found] = []
        # Shown as they are. Which date they are about is for the person to see.
        self.date_changes: list[Found] = []
        self.pages_to_check: list[PageToCheck] = []


async def _find(
    models: Models, library: Library, documents: list[ReadDocument], deadline: Deadline | None
) -> _FoundAll:
    result = _FoundAll()

    def place_of(item: _Date | _Paper | _Change, window: Window) -> Place | None:
        place = window.find(item.page, item.quote)
        if place is None:
            result.pages_to_check.append(window.not_found(item.page))
        return None if place is None or window.is_left_to_next(place) else place

    def take(answer: _DatesAndPapers, window: Window) -> None:
        for d in answer.dates:
            if place := place_of(d, window):
                claim = Claim(d.day, d.time, d.after_submission)
                text = d.summary.strip() or place.source.quote
                result.dates.append(read_date(d.kind, text, place, claim, deadline.day if deadline else None))
        for p in answer.papers:
            if place := place_of(p, window):
                paper = _as_found(Kind.CONDITION, p.name, place)
                result.papers.append(paper)
                result.stages[id(paper)] = p.stage
        for c in answer.changes:
            if place := place_of(c, window):
                changed = result.changes if c.about is _About.PAPER else result.date_changes
                changed.append(_as_found(Kind.CHANGE, c.summary, place))

    unread = await Reader(INSTRUCTIONS, _DatesAndPapers, take).read(models, library, documents)
    order = {id(d): i for i, d in enumerate(documents)}
    for found in (result.papers, result.changes, result.date_changes):
        found.sort(key=lambda f: (order[id(f.document)], f.part.number, f.offset))

    with_papers = {(id(f.document), f.part.number) for f in (*result.papers, *result.changes)}
    result.pages_to_check = pages_to_check(
        documents,
        result.pages_to_check + unread,
        lambda d, p: (
            names_another_date(p, result.dates)
            or (bool(ASKS_FOR_A_PAPER.search(p.text)) and (id(d), p.number) not in with_papers)
        ),
    )
    return result


def _as_found(kind: Kind, summary: str, place: Place) -> Found:
    """As `tidy` and `changes` take it: a paper to hand in is a condition that no number belongs to."""
    text = summary.strip() or place.source.quote
    return Found(kind, text, place.source, NOT_A_NUMBER, place.document, place.part, place.offset)


async def _once(models: Models, library: Library, papers: list[Found]) -> tuple[list[Found], dict[int, list[Found]]]:
    """Each paper once, and where else it is named, by its identity. Without an answer the list is only longer."""
    if len(papers) < 2:
        return papers, {}
    entries = [{"number": n, "name": p.summary, "quote": p.source.quote} for n, p in enumerate(papers, 1)]
    question = Question(Tier.STRONG, REPEATS, as_data({"papers": entries}), _Repeats, MAX_OUTPUT_TOKENS)
    try:
        answer = await library.ask(models, question)
    except (BudgetReachedError, ProviderError):
        # The reading is paid for.
        answer = None
    first_of = {r.number: r.same_as for r in answer.repeats} if answer else {}
    kept: dict[int, Found] = {}
    also_at: dict[int, list[Found]] = {}
    for number, paper in enumerate(papers, 1):
        first = kept.get(first_of.get(number, 0))
        if first and _is_as_large(paper, first):
            also_at.setdefault(id(first), []).append(paper)
        else:
            kept[number] = paper
    return list(kept.values()), also_at


def _is_as_large(paper: Found, first: Found) -> bool:
    """What code can check of a repeat: a guarantee of another amount, or a report on another year, is another
    paper, and a later document can name one again after an earlier document was changed."""
    dates = {p.document.document.published_at for p in (paper, first)}
    return len(dates) == 1 and _numbers(paper) <= _numbers(first)


def _numbers(paper: Found) -> set[float | str]:
    """Without the numbers of annexes and paragraphs, and the years of laws, which one place has and another not."""
    names = r"(?:נספח|סעיף|טופס|פרק)(?: מס'?)? ?[\d.]+|(?<!\d)19\d\d(?!\d)|תש[א-ת\"״']+[\s,–-]*20\d\d"
    return amounts(re.sub(names, " ", paper.source.quote))


def _paper(current: Current, stages: dict[int, PaperStage], also_at: dict[int, list[Found]]) -> Paper:
    original = current.replaced or current.condition
    repeats = also_at.get(id(original), [])
    # The earliest stage that any place gives, because a paper that is missing from an offer cannot be added. One
    # that only a later document asks for has none, so it counts as part of the offer.
    named = {stages[id(f)] for f in (original, *repeats) if id(f) in stages}
    stage = next((s for s in PaperStage if s in named), PaperStage.OFFER)
    return Paper(
        # What changed is in the quote.
        name=original.summary,
        source=current.condition.source,
        stage=stage,
        is_cancelled=current.is_cancelled,
        replaced=current.replaced.source if current.replaced else None,
        also_at=[f.source for f in repeats],
    )
