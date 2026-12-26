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
    # A model claimed a condition here, but its quote is not in the document.
    QUOTE_NOT_FOUND = "quote_not_found"
    # Words such as "minimum turnover" are here, but no condition was found.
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


class Failure(Message):
    """Sent with an error status. What was spent is known also then."""

    error: Text
    cost_usd: Dollars


MESSAGES: list[type[BaseModel]] = [CardRequest, Card, QuestionRequest, Answer, Failure]


def schema() -> dict[str, Any]:
    _, definitions = models_json_schema([(m, "validation") for m in MESSAGES], by_alias=True)
    return definitions


if __name__ == "__main__":
    SCHEMA_FILE.write_text(json.dumps(schema(), indent=2, ensure_ascii=False) + "\n")
