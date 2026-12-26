"""The whole tool over HTTP, with real PDFs and a fake model."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from conftest import ANSWERS, BOOKLET, FIXTURES, FakeProvider
from fastapi.testclient import TestClient

from triage.contract import DatesAndPapers, DatesAndPapersRequest, Document
from triage.server import create_app

DEADLINE = "המועד האחרון להגשת הצעות: 15.2.2027 בשעה 12:00."
GUARANTEE = "המציע צירף להצעתו ערבות הצעה בלתי מותנית על סך 50,000 ש\"ח, בתוקף עד יום 15.5.2027, בנוסח שבנספח ג'."
CERTIFICATE = "בידי המציע תעודת הסמכה תקפה לתקן ISO 27001 לניהול אבטחת מידע."
APPROVALS = 'ובידיו כל האישורים הנדרשים לפי חוק עסקאות גופים ציבוריים, התשל"ו-1976.'
NO_CERTIFICATE = "סעיף 2.6 מבוטל."


def a_date(page: int, quote: str, kind: str, day: str | None, time: str | None = None) -> dict[str, object]:
    return {"kind": kind, "page": page, "quote": quote, "summary": "מועד", "day": day, "time": time,
            "after_submission": None}  # fmt: skip


def a_paper(page: int, quote: str, name: str, stage: str = "offer") -> dict[str, object]:
    return {"page": page, "quote": quote, "name": name, "stage": stage}


def read(data: dict[str, Any]) -> object:
    if data["document"] == ANSWERS.name:
        change = {"about": "paper", "page": 1, "quote": NO_CERTIFICATE, "summary": "אין צורך בתעודה"}
        return {"dates": [], "papers": [], "changes": [change]}
    return {
        "dates": [
            a_date(1, DEADLINE, "submission", "2027-02-15", "12:00"),
            a_date(4, GUARANTEE, "guarantee_validity", "2027-05-15"),
        ],
        "papers": [
            a_paper(4, CERTIFICATE, "תעודת ISO 27001"),
            a_paper(4, GUARANTEE, "ערבות הצעה"),
            a_paper(3, APPROVALS, "אישורים לפי חוק עסקאות גופים ציבוריים"),
        ],
        "changes": [],
    }


@pytest.fixture
def provider() -> FakeProvider:
    return FakeProvider(
        DatesAndPapers=read,
        Repeats=lambda _: {"repeats": []},
        Links=lambda _: {"links": [{"change": 1, "condition": 2, "effect": "cancels"}]},
    )


@pytest.fixture
def client(provider: FakeProvider, tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(FIXTURES, tmp_path / "library.sqlite", lambda: provider)) as client:
        yield client


def ask(client: TestClient, *documents: Document, limit: float = 1) -> DatesAndPapers:
    request = DatesAndPapersRequest(
        documents=list(documents), deadline_date="2027-02-15", deadline_time="12:00", max_cost_usd=limit
    )
    response = client.post("/dates-and-papers", json=json.loads(request.model_dump_json(by_alias=True)))
    assert response.status_code == 200, response.text
    return DatesAndPapers.model_validate(response.json())


def test_lists_dates_and_papers_with_their_quotes_and_pages(client: TestClient) -> None:
    result = ask(client, BOOKLET)
    assert [(d.kind, d.date, d.time, d.status, d.source.page) for d in result.dates] == [
        ("submission", "2027-02-15", "12:00", "stands", 1),
        ("guarantee_validity", "2027-05-15", None, "stands", 4),
    ]
    # In the order of the documents, whatever the order of the answer.
    assert [(p.source.page, p.name) for p in result.papers] == [
        (3, "אישורים לפי חוק עסקאות גופים ציבוריים"),
        (4, "תעודת ISO 27001"),
        (4, "ערבות הצעה"),
    ]
    assert "50,000" in result.papers[2].source.quote
    assert [(p.page, p.why) for p in result.pages_to_check] == [(6, "no_text")]
    assert (result.pages, result.unmatched_changes) == (8, [])


def test_a_later_document_cancels_a_paper(client: TestClient) -> None:
    papers = ask(client, BOOKLET, ANSWERS).papers
    assert [p.is_cancelled for p in papers] == [False, True, False]
    assert papers[1].source.quote == NO_CERTIFICATE
    assert papers[1].name == "תעודת ISO 27001"
    assert papers[1].replaced and "27001" in papers[1].replaced.quote


def test_a_claim_whose_quote_is_not_there_is_dropped_and_its_page_is_listed(
    client: TestClient, provider: FakeProvider
) -> None:
    made_up = a_date(2, "כנס מציעים יתקיים ביום 1.1.2027", "conference", "2027-01-01")
    provider.scripts["DatesAndPapers"] = lambda _: {"dates": [made_up], "papers": [], "changes": []}
    result = ask(client, BOOKLET)
    assert result.dates == []
    # Page 1 has the deadline and page 4 the guarantee, and neither is in the list.
    assert [(p.page, p.why) for p in result.pages_to_check] == [
        (1, "words_only"), (2, "quote_not_found"), (4, "words_only"), (6, "no_text"),
    ]  # fmt: skip


def test_a_repeated_paper_stands_once_unless_its_amount_differs(client: TestClient, provider: FakeProvider) -> None:
    provider.scripts["Repeats"] = lambda _: {"repeats": [{"number": 2, "same_as": 1}, {"number": 3, "same_as": 1}]}
    papers = ask(client, BOOKLET).papers
    # The first entry has no number, so the certificate can be the same. The guarantee of 50,000 cannot.
    assert [(p.name, len(p.also_at)) for p in papers] == [("תעודת ISO 27001", 1), ("ערבות הצעה", 0)]


@pytest.mark.parametrize(("changes", "expected"), [([], 1), ([NO_CERTIFICATE], 2)])
def test_a_later_document_repeats_a_paper_unless_one_was_changed_since(
    client: TestClient, provider: FakeProvider, changes: list[str], expected: int
) -> None:
    def answer(data: dict[str, Any]) -> object:
        if data["document"] == BOOKLET.name:
            return {"dates": [], "papers": [a_paper(4, CERTIFICATE, "תעודה")], "changes": []}
        found = [{"about": "paper", "page": 1, "quote": quote, "summary": "שינוי"} for quote in changes]
        return {"dates": [], "papers": [a_paper(1, NO_CERTIFICATE, "תעודה")], "changes": found}

    provider.scripts |= {"DatesAndPapers": answer, "Links": lambda _: {"links": []}}
    provider.scripts["Repeats"] = lambda _: {"repeats": [{"number": 2, "same_as": 1}]}
    assert len(ask(client, BOOKLET, ANSWERS).papers) == expected


def test_a_repeated_paper_names_its_other_places(client: TestClient, provider: FakeProvider) -> None:
    provider.scripts["DatesAndPapers"] = lambda _: {
        "dates": [],
        "papers": [
            a_paper(3, APPROVALS, "אישורים"),
            a_paper(3, "המציע הוא תאגיד הרשום כדין בישראל", "תעודת רישום", "winner"),
        ],
        "changes": [],
    }
    provider.scripts["Repeats"] = lambda _: {"repeats": [{"number": 2, "same_as": 1}, {"number": 1, "same_as": 2}]}
    [paper] = ask(client, BOOKLET).papers
    # One place asks for it with the offer, and that one counts.
    assert paper.stage == "offer"
    assert [s.page for s in paper.also_at] == [3]


def test_a_small_budget_gives_a_list_that_says_what_was_not_read(client: TestClient) -> None:
    result = ask(client, BOOKLET, limit=0.0001)
    assert (result.dates, result.papers) == ([], [])
    assert {p.why for p in result.pages_to_check} == {"not_read", "no_text"}
    assert result.cost_usd <= 0.0001


def test_a_cancelled_meeting_is_shown_as_a_change(client: TestClient, provider: FakeProvider) -> None:
    change = {"about": "date", "page": 1, "quote": NO_CERTIFICATE, "summary": "הכנס מבוטל"}
    provider.scripts["DatesAndPapers"] = lambda _: {"dates": [], "papers": [], "changes": [change]}
    assert [c.text for c in ask(client, ANSWERS).unmatched_changes] == ["הכנס מבוטל"]


def test_a_failed_last_call_does_not_lose_what_was_found(client: TestClient, provider: FakeProvider) -> None:
    def fail(_: object) -> object:
        raise TimeoutError

    provider.scripts |= {"Links": fail, "Repeats": fail}
    result = ask(client, BOOKLET, ANSWERS)
    assert (len(result.dates), len(result.papers), len(result.unmatched_changes)) == (2, 3, 1)
