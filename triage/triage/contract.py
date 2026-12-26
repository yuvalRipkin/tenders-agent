"""What the agent and this service send each other. The agent has the same shapes in zod.

`contract/schema.json` is written from this file, and the tests of both sides check that they match it.
After a change here: `uv run python -m triage.contract`.
"""

import json
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from pydantic.json_schema import models_json_schema

SCHEMA_FILE = Path(__file__).parent.parent / "contract" / "schema.json"

Text = Annotated[str, Field(min_length=1)]
Dollars = Annotated[float, Field(ge=0)]


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel, populate_by_name=True)


class Document(Message):
    id: Text
    name: Text
    # Inside the folder of downloaded documents, such as `4000627050/0A1B.pdf`.
    file: Text
    # UTC instant. A later document can change a condition of an earlier one.
    published_at: str | None


class YearTurnover(Message):
    year: int
    nis: Annotated[float, Field(ge=0)]


class StaffGroup(Message):
    role: Text
    count: Annotated[int, Field(ge=0)]
    # Such as years of experience and degrees.
    detail: str | None


class Project(Message):
    customer: Text
    # Such as `government ministry` or `private company`.
    customer_type: Text
    from_year: int
    # Null while it goes on.
    to_year: int | None
    nis: float | None
    description: Text


class Company(Message):
    """What is known about the company. A fact that is missing is unknown, and never a no."""

    id: Text
    founded_year: int | None
    turnover: list[YearTurnover]
    staff: list[StaffGroup]
    certificates: list[Text]
    projects: list[Project]
    # Anything else, one fact each, such as a security clearance.
    other: list[Text]


class CardRequest(Message):
    documents: Annotated[list[Document], Field(min_length=1)]
    company: Company
    # Calendar date in Israel, `YYYY-MM-DD`.
    today: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]
    # Last moment to hand in an offer, as a UTC instant. Conditions often count back from it.
    deadline: str | None
    max_cost_usd: Annotated[float, Field(gt=0)]


class QuestionRequest(Message):
    documents: Annotated[list[Document], Field(min_length=1)]
    question: Annotated[str, Field(min_length=1, max_length=1000)]
    max_cost_usd: Annotated[float, Field(gt=0)]


class DatesAndPapersRequest(Message):
    documents: Annotated[list[Document], Field(min_length=1)]
    # The last moment to hand in an offer, as the official page gives it: the date and the time in Israel.
    deadline_date: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None
    deadline_time: Annotated[str, Field(pattern=r"^\d{2}:\d{2}$")] | None
    max_cost_usd: Annotated[float, Field(gt=0)]


class Source(Message):
    """Where a quote is. Code found it there, so it is never the word of a model."""

    document_id: Text
    quote: Text
    # Of a PDF, as a PDF reader counts pages. Null for a Word file, which has no fixed pages.
    page: int | None
    # The heading above the quote in a Word file. Null for a PDF.
    section: str | None


class Status(StrEnum):
    MET = "met"
    UNMET = "unmet"
    # The facts do not tell, or the condition was not judged.
    UNKNOWN = "unknown"
    # A later document cancelled the condition.
    CANCELLED = "cancelled"


class Group(StrEnum):
    # Whether the offer is considered at all.
    DECIDES = "decides"
    # A paper or formality that every ordinary business can hand in. Not compared with the company.
    PAPER = "paper"
    # Asked for in the offer, probably only for its score, or from the winner. Not compared either.
    DESCRIBED = "described"


class Condition(Message):
    # In Hebrew and in the words of a model. The quote is what counts.
    requirement: Text
    source: Source
    status: Status
    reason: Text
    # The fact that would settle it, when the company has not given it.
    missing_fact: str | None
    # What an earlier document said, when `source` is a later one that changed it.
    replaced: Source | None
    # Where else the documents ask for the same, such as the offer form.
    also_at: list[Source]
    group: Group


class Point(Message):
    text: Text
    source: Source


class PageProblem(StrEnum):
    # Probably scanned.
    NO_TEXT = "no_text"
    # There is text, and beside it a picture that was not read.
    PICTURE = "picture"
    # The file gives letters in an order that nobody can read.
    GARBLED = "garbled"
    # The budget or the time ran out, or the model gave no usable answer.
    NOT_READ = "not_read"
    # A model claimed something here, such as a condition, but its quote is not in the document.
    QUOTE_NOT_FOUND = "quote_not_found"
    # Words such as "minimum turnover" are here, but nothing of the kind was found.
    WORDS_ONLY = "words_only"


class PageToCheck(Message):
    document_id: Text
    page: int | None
    section: str | None
    why: PageProblem


class UnreadDocument(Message):
    document_id: Text
    reason: Text


class Recommendation(StrEnum):
    GO = "go"
    CHECK_FIRST = "check_first"
    NO = "no"


class Card(Message):
    recommendation: Recommendation
    conditions: list[Condition]
    # How offers are scored.
    criteria: list[Point]
    # The most serious first.
    risks: list[Point]
    # Changes in later documents that could not be matched to a condition.
    unmatched_changes: list[Point]
    pages_to_check: list[PageToCheck]
    unread_documents: list[UnreadDocument]
    pages: int
    cost_usd: Dollars


class Answer(Message):
    # Null when the documents do not answer the question.
    answer: str | None
    sources: list[Source]
    pages_to_check: list[PageToCheck]
    unread_documents: list[UnreadDocument]
    cost_usd: Dollars


class DateKind(StrEnum):
    QUESTIONS = "questions"
    ANSWERS = "answers"
    CONFERENCE = "conference"
    # From when offers can be handed in.
    OPENING = "opening"
    SUBMISSION = "submission"
    OFFER_VALIDITY = "offer_validity"
    # Of the guarantee of the offer, not of the one that a winner gives.
    GUARANTEE_VALIDITY = "guarantee_validity"
    OTHER = "other"


class DateStatus(StrEnum):
    STANDS = "stands"
    # The official page or a later document gives another date.
    REPLACED = "replaced"
    # The documents or the official page disagree, and code cannot tell which one stands.
    UNCLEAR = "unclear"


class TenderDate(Message):
    kind: DateKind
    # In Hebrew and in the words of a model. The quote is what counts.
    text: Text
    source: Source
    # `YYYY-MM-DD`. Null when the documents give only a rule that code did not count, or a date it cannot read.
    date: str | None
    # `HH:MM`, when the quote states it.
    time: str | None
    # The quote gives a period, such as 90 days, and code counted it from the deadline of the official page.
    is_counted: bool
    status: DateStatus
    also_at: list[Source]


class PaperStage(StrEnum):
    # From the earliest to the latest.
    OFFER = "offer"
    # Only if the customer asks for it before it chooses.
    ON_REQUEST = "on_request"
    WINNER = "winner"


class Paper(Message):
    name: Text
    source: Source
    stage: PaperStage
    # A later document cancelled it.
    is_cancelled: bool
    # What an earlier document said, when `source` is a later one that changed it.
    replaced: Source | None
    also_at: list[Source]


class DatesAndPapers(Message):
    # By date. Those without one come last.
    dates: list[TenderDate]
    # In the order of the documents.
    papers: list[Paper]
    # Changes in later documents that could not be matched to a paper, and those of dates that name no new date.
    unmatched_changes: list[Point]
    pages_to_check: list[PageToCheck]
    unread_documents: list[UnreadDocument]
    pages: int
    cost_usd: Dollars


class Failure(Message):
    """Sent with an error status. What was spent is known also then."""

    error: Text
    cost_usd: Dollars


MESSAGES: list[type[BaseModel]] = [
    CardRequest,
    Card,
    QuestionRequest,
    Answer,
    DatesAndPapersRequest,
    DatesAndPapers,
    Failure,
]


def schema() -> dict[str, Any]:
    _, definitions = models_json_schema([(m, "validation") for m in MESSAGES], by_alias=True)
    return definitions


if __name__ == "__main__":
    SCHEMA_FILE.write_text(json.dumps(schema(), indent=2, ensure_ascii=False) + "\n")
