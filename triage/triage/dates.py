"""The dates of a tender, after a model found their sentences. Code reads each date from its quote, counts periods
such as "90 days after the last date", and says which of two different dates stands."""

import calendar
import re
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from triage.contract import DateKind, DateStatus, TenderDate
from triage.documents import Part
from triage.reading import Place
from triage.text import clocks, dates, numbers

# Each of these has one date in a tender, so two different ones cannot both stand.
ONLY_ONE = (DateKind.QUESTIONS, DateKind.ANSWERS, DateKind.OPENING, DateKind.SUBMISSION)
VALIDITY = (DateKind.OFFER_VALIDITY, DateKind.GUARANTEE_VALIDITY)

# Words before a date that make it one of the tender. A page with such a date that is not in the list is shown.
_BEFORE_A_DATE = re.compile(
    r"מועד|נדח|הארכ|יוארך|הוארך|כנס|סיור|מפגש|הבהרה|ל?הגש(?:ת|ה)|עד ל?(?:יום|תאריך)|לא יאוחר|בתוקף|תוקפ"
)
WORDS_BEFORE = 70


class Unit(StrEnum):
    DAYS = "days"
    MONTHS = "months"
    # Such as work days, which code does not count.
    OTHER = "other"


class Period(BaseModel):
    """A date that the documents give as a time after the last date for handing in offers."""

    model_config = ConfigDict(extra="forbid")
    count: int
    unit: Unit


@dataclass(frozen=True)
class FoundDate:
    kind: DateKind
    summary: str
    place: Place
    day: date | None
    time: str | None
    is_counted: bool = False
    status: DateStatus = DateStatus.STANDS
    also_at: list[Place] = field(default_factory=list)

    @property
    def published(self) -> str:
        return self.place.document.document.published_at or ""

    def message(self) -> TenderDate:
        return TenderDate(
            kind=self.kind,
            text=self.summary,
            source=self.place.source,
            date=self.day.isoformat() if self.day else None,
            time=self.time,
            is_counted=self.is_counted,
            status=self.status,
            also_at=[place.source for place in self.also_at],
        )


@dataclass(frozen=True)
class Deadline:
    """Of the official page."""

    day: date
    time: str | None


@dataclass(frozen=True)
class Claim:
    """What a model read in a quote. Each part counts only when the quote states it."""

    day: str | None
    time: str | None
    after_submission: Period | None


def read_date(kind: DateKind, summary: str, place: Place, claim: Claim, deadline: date | None) -> FoundDate:
    quote, period = place.source.quote, claim.after_submission
    time = claim.time if claim.time in clocks(quote) else None
    found = FoundDate(kind, summary, place, _day(claim.day, quote), time)
    if found.day is None and period and deadline and kind in VALIDITY and _states(quote, period):
        return replace(found, day=_after(deadline, period), is_counted=True)
    return found


def _day(claimed: str | None, quote: str) -> date | None:
    stated = {day for _, day in dates(quote)}
    if claimed is None:
        return None
    try:
        day = date.fromisoformat(claimed)
    except ValueError:
        day = None
    if day in stated:
        return day
    # The model misread it. With one date in the quote, there is no doubt which one it means.
    return next(iter(stated)) if len(stated) == 1 else None


def _states(quote: str, period: Period) -> bool:
    """Only plain days and months, counted from the date for handing in offers."""
    unit = {Unit.DAYS: r"ימים|יום", Unit.MONTHS: r"חודשים|חודש", Unit.OTHER: r"(?!)"}[period.unit]
    is_plain = re.search(unit, quote) and not re.search(r"(?:ימי|יום) (?:עבודה|עסקים)", quote)
    is_from_deadline = re.search(r"מועד[^.]{0,30}(?:הגשת|הגשה)", quote)
    return bool(period.count > 0 and is_plain and is_from_deadline and period.count in numbers(quote))


def _after(start: date, period: Period) -> date | None:
    try:
        if period.unit is Unit.DAYS:
            return start + timedelta(days=period.count)
        months = start.month - 1 + period.count
        year, month = start.year + months // 12, months % 12 + 1
        return date(year, month, min(start.day, calendar.monthrange(year, month)[1]))
    except (OverflowError, ValueError):
        return None


def in_order(found: Iterable[FoundDate], deadline: Deadline | None) -> list[FoundDate]:
    """Each date once, with the one that stands marked."""
    once: list[FoundDate] = []
    # The newest document first, so that it is the one quoted.
    for new in sorted(found, key=lambda d: d.published, reverse=True):
        same = next((i for i, d in enumerate(once) if _is_same(d, new)), None)
        if same is None:
            once.append(new)
            continue
        first = once[same]
        # The one that states the hour says more.
        best, other = (new, first) if new.time and not first.time else (first, new)
        once[same] = replace(best, also_at=[*first.also_at, other.place])
    settled = [replace(d, status=_status(d, once, deadline)) for d in once]
    return sorted(settled, key=lambda d: (d.day or date.max, d.time or "24", list(DateKind).index(d.kind)))


def _is_same(a: FoundDate, b: FoundDate) -> bool:
    if a.kind != b.kind or a.day != b.day or (a.time and b.time and a.time != b.time):
        return False
    # Two events can be on one day, and two rules without a date can differ.
    is_named = a.kind is not DateKind.OTHER and a.day is not None
    return is_named or a.place.source.quote == b.place.source.quote


def _status(d: FoundDate, everything: list[FoundDate], deadline: Deadline | None) -> DateStatus:
    if d.kind not in ONLY_ONE or d.day is None:
        return DateStatus.STANDS
    rivals = [other for other in everything if other.kind == d.kind and other.day]
    # In a real tender the latest document repeats an older date, so for offers the official page decides.
    if d.kind is DateKind.SUBMISSION and deadline:
        if _is_at(d, deadline):
            return DateStatus.STANDS
        return DateStatus.REPLACED if any(_is_at(r, deadline) for r in rivals) else DateStatus.UNCLEAR
    if len(rivals) == 1:
        return DateStatus.STANDS
    newest = max(r.published for r in rivals)
    in_newest = [r for r in rivals if r.published == newest]
    # Without the date of every document, nobody can tell which one is later.
    if len(in_newest) > 1 or not all(r.published for r in rivals):
        return DateStatus.UNCLEAR
    return DateStatus.STANDS if d is in_newest[0] else DateStatus.REPLACED


def _is_at(d: FoundDate, deadline: Deadline) -> bool:
    return d.day == deadline.day and (d.time is None or deadline.time is None or d.time == deadline.time)


def names_another_date(part: Part, found: list[FoundDate]) -> bool:
    """Whether the page has a date of the tender, by the words before it, that is nowhere in the list."""
    known = {day for d in found for place in (d.place, *d.also_at) for _, day in dates(place.source.quote)}
    text = " ".join(part.text.split())
    return any(
        day not in known and _BEFORE_A_DATE.search(text[max(0, start - WORDS_BEFORE) : start])
        for start, day in dates(text)
    )
