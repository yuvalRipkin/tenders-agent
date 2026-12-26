"""The whole service over HTTP, with a real PDF and a fake model."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from conftest import ANSWERS, BOOKLET, COMPANY, FIXTURES, FakeProvider, item
from fastapi.testclient import TestClient

from triage.contract import Card, CardRequest, Document
from triage.server import create_app

DEVELOPERS = "המציע מעסיק לפחות עשרה מפתחי תוכנה בעלי ניסיון של שלוש שנים לפחות."
TURNOVER = 'מחזור ההכנסות של המציע עמד על 2,000,000 ש"ח לפחות בכל אחת מהשנים 2023, 2024 ו-2025.'
CERTIFICATE = "בידי המציע תעודת הסמכה תקפה לתקן ISO 27001 לניהול אבטחת מידע."
FINE = 'הזוכה ישלם פיצוי מוסכם בסך 5,000 ש"ח בגין כל יום של איחור במסירת אבן דרך, ללא תקרה.'
FEWER = "סעיף 2.5 יתוקן כך: המציע מעסיק לפחות שישה מפתחי תוכנה בעלי ניסיון של שלוש שנים לפחות."
NO_CERTIFICATE = "סעיף 2.6 מבוטל."
IN_YEARS = {"comparison": "turnover_each_year", "at_least": 2_000_000, "years": [2023, 2024, 2025]}


def read(data: dict[str, Any]) -> object:
    if data["document"] == ANSWERS.name:
        return {"items": [item(1, FEWER, "change"), item(1, NO_CERTIFICATE, "change")]}
    return {
        "items": [
            item(3, TURNOVER, measure=IN_YEARS),
            item(3, DEVELOPERS),
            item(4, CERTIFICATE),
            item(5, "ניסיון המציע מעבר לנדרש בתנאי הסף 25%", "criterion"),
            item(7, FINE, "risk"),
        ]
    }


def judge(data: dict[str, Any]) -> object:
    """Eight developers: enough for six, not for ten. The certificate is not in the facts."""

    def one(c: dict[str, Any]) -> dict[str, Any]:
        status, facts = "unknown", list[str]()
        if "מפתחי" in c["quote"]:
            status, facts = ("met" if "שישה" in c["quote"] else "unmet"), ["staff_1"]
        return {"number": c["number"], "status": status, "facts": facts, "reason": "הסבר", "missing_fact": None}

    return {"judgments": [one(c) for c in data["conditions"]]}


def link(data: dict[str, Any]) -> object:
    number = {("developers" if "מפתחי" in c["quote"] else "other"): c["number"] for c in data["conditions"]}
    certificate = next(c["number"] for c in data["conditions"] if "ISO" in c["quote"])
    return {
        "links": [
            {"change": 1, "condition": number["developers"], "effect": "replaces"},
            {"change": 2, "condition": certificate, "effect": "cancels"},
        ]
    }


NOTHING_TO_TIDY: dict[str, Any] = {"conditions": [], "serious_risks": []}


@pytest.fixture
def provider() -> FakeProvider:
    return FakeProvider(Items=read, Judgments=judge, Links=link, Order=lambda _: NOTHING_TO_TIDY)


@pytest.fixture
def client(provider: FakeProvider, tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(FIXTURES, tmp_path / "library.sqlite", lambda: provider)) as client:
        yield client


def ask(client: TestClient, *documents: Document, limit: float = 1) -> Card:
    request = CardRequest(
        documents=list(documents), company=COMPANY, today="2026-12-26", deadline=None, max_cost_usd=limit
    )
    response = client.post("/card", json=json.loads(request.model_dump_json(by_alias=True)))
    assert response.status_code == 200, response.text
    return Card.model_validate(response.json())


def test_an_unmet_condition_makes_it_a_no_with_its_quote_and_page(client: TestClient) -> None:
    card = ask(client, BOOKLET)
    assert card.recommendation == "no"
    assert [(c.source.page, c.status) for c in card.conditions] == [(3, "met"), (3, "unmet"), (4, "unknown")]
    assert card.conditions[1].source.quote == DEVELOPERS
    assert [(p.page, p.why) for p in card.pages_to_check] == [(6, "no_text")]
    assert card.criteria[0].source.page == 5
    assert card.risks[0].source.quote == FINE
    assert card.pages == 8
    assert 0 < card.cost_usd < 0.01


def test_later_answers_replace_and_cancel_conditions(client: TestClient) -> None:
    card = ask(client, BOOKLET, ANSWERS)
    turnover, developers, certificate = card.conditions
    assert turnover.replaced is None
    assert (developers.status, developers.source.document_id) == ("met", ANSWERS.id)
    assert developers.replaced and developers.replaced.quote == DEVELOPERS
    assert certificate.status == "cancelled"
    # All conditions are met, but one page is a scan.
    assert card.recommendation == "check_first"


def test_one_sentence_can_cancel_two_conditions(client: TestClient, provider: FakeProvider) -> None:
    def cancel_both(_: dict[str, Any]) -> object:
        numbers = ((1, 2), (1, 3), (2, 3))
        return {"links": [{"change": a, "condition": b, "effect": "cancels"} for a, b in numbers]}

    provider.scripts["Links"] = cancel_both
    card = ask(client, BOOKLET, ANSWERS)
    assert [c.status for c in card.conditions] == ["met", "cancelled", "cancelled"]


def test_a_cancelled_paper_is_shown_as_cancelled(client: TestClient, provider: FakeProvider) -> None:
    papers: list[dict[str, Any]] = [{"number": n, "covered_by": [], "group": "paper"} for n in (1, 2, 3)]
    provider.scripts["Order"] = lambda _: NOTHING_TO_TIDY | {"conditions": papers}
    card = ask(client, BOOKLET, ANSWERS)
    assert [c.status for c in card.conditions] == ["met", "met", "cancelled"]


def test_a_change_counts_only_when_its_document_is_later(client: TestClient) -> None:
    undated = ANSWERS.model_copy(update={"published_at": None})
    card = ask(client, BOOKLET, undated)
    assert len(card.unmatched_changes) == 2
    assert card.recommendation == "no"


def test_a_repeated_condition_stands_once_and_a_routine_paper_is_not_judged(
    client: TestClient, provider: FakeProvider
) -> None:
    places = [
        {"number": 2, "covered_by": [], "group": "paper"},
        {"number": 3, "covered_by": [1], "group": "decides"},
    ]
    provider.scripts["Order"] = lambda _: NOTHING_TO_TIDY | {"conditions": places}
    card = ask(client, BOOKLET)
    # The certificate names a number (27001) that the first condition does not have, so it stays.
    shown = [(c.source.page, c.group, c.status) for c in card.conditions]
    assert shown == [(3, "decides", "met"), (3, "paper", "unknown"), (4, "decides", "unknown")]
    [judged] = [data for name, data in provider.asked if name == "Judgments"]
    assert ["תעודת הסמכה" in c["quote"] for c in judged["conditions"]] == [True]


def test_a_file_that_cannot_be_read_is_named_and_prevents_a_go(client: TestClient) -> None:
    missing = Document(id="C3", name="נספח", file="missing.pdf", published_at=None)
    card = ask(client, missing)
    assert [d.document_id for d in card.unread_documents] == ["C3"]
    assert card.recommendation == "check_first"


def test_the_second_card_costs_only_the_search(client: TestClient, provider: FakeProvider) -> None:
    first = ask(client, BOOKLET)
    asked = len(provider.asked)
    second = ask(client, BOOKLET)
    assert len(provider.asked) == asked
    assert second.conditions == first.conditions
    assert second.cost_usd < first.cost_usd / 5


def test_a_small_budget_gives_a_card_that_says_what_was_not_read(client: TestClient) -> None:
    card = ask(client, BOOKLET, limit=0.0001)
    assert card.recommendation == "check_first"
    assert {p.why for p in card.pages_to_check} == {"not_read", "no_text"}
    assert card.cost_usd <= 0.0001


def test_only_the_quoted_text_and_no_tender_text_is_in_the_instructions(
    client: TestClient, provider: FakeProvider
) -> None:
    ask(client, BOOKLET)
    [judged] = [data for name, data in provider.asked if name == "Judgments"]
    assert judged["facts_of_the_company"]["staff_1"].startswith("Staff: 8")
    assert {len(c["passages"]) for c in judged["conditions"]} == {2}


def test_refuses_a_request_of_the_wrong_shape(client: TestClient) -> None:
    assert client.post("/card", json={"documents": []}).status_code == 422
