import asyncio
from typing import Any

import pytest
from conftest import BOOKLET, FakeProvider, Script, item, models_for

from triage import conditions
from triage.contract import PageProblem
from triage.documents import Part, ReadDocument
from triage.library import Library


def document(*pages: str) -> ReadDocument:
    return ReadDocument(BOOKLET, "print", [Part(n, text) for n, text in enumerate(pages, 1)])


def find(provider: FakeProvider, library: Library, *pages: str, limit: float = 1) -> conditions.Findings:
    return asyncio.run(conditions.find(models_for(provider, limit), library, [document(*pages)]))


def always(*items: dict[str, Any]) -> Script:
    return lambda _: {"items": list(items)}


SOFTWARE = "המציע פעיל בתחום פיתוח התוכנה חמש שנים לפחות."


def test_the_page_of_a_quote_is_where_code_finds_it(library: Library) -> None:
    provider = FakeProvider(Items=always(item(1, SOFTWARE)))
    [found] = find(provider, library, "עמוד ראשון של החוברת", f"2.1 {SOFTWARE}").items
    assert (found.source.page, found.source.quote) == (2, SOFTWARE)


def test_a_condition_with_made_up_words_is_not_shown_and_its_page_is(library: Library) -> None:
    provider = FakeProvider(Items=always(item(2, "המציע מעסיק מאה עובדים לפחות במשרה מלאה")))
    result = find(provider, library, "עמוד ראשון", SOFTWARE)
    assert result.items == []
    assert [(p.page, p.why) for p in result.pages_to_check] == [(2, PageProblem.QUOTE_NOT_FOUND)]


def test_a_quote_can_go_on_to_the_next_page(library: Library) -> None:
    provider = FakeProvider(Items=always(item(1, SOFTWARE)))
    [found] = find(provider, library, SOFTWARE[:25], SOFTWARE[25:]).items
    assert found.source.page == 1


def test_a_page_with_words_of_a_condition_and_none_found_is_shown(library: Library) -> None:
    result = find(FakeProvider(Items=always()), library, "כללי", "להלן תנאי הסף של המכרז")
    assert [(p.page, p.why) for p in result.pages_to_check] == [(2, PageProblem.WORDS_ONLY)]


def test_pages_that_two_windows_share_are_reported_once(library: Library, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(conditions, "WINDOW_CHARACTERS", 130)
    pages = [f"{n} {'טקסט ' * 5} תנאי מספר {n} של המציע כאן" for n in range(1, 8)]

    def every_page(data: dict[str, Any]) -> object:
        return {"items": [item(p["page"], p["text"]) for p in data["pages"]]}

    provider = FakeProvider(Items=every_page)
    result = find(provider, library, *pages)
    assert len(provider.asked) > 2
    assert [i.source.page for i in result.items] == [1, 2, 3, 4, 5, 6, 7]


def test_an_answer_that_is_cut_off_is_asked_again_by_halves(library: Library) -> None:
    def too_long(data: dict[str, Any]) -> object:
        pages = data["pages"]
        return None if len(pages) > 2 else {"items": [item(p["page"], p["text"]) for p in pages]}

    pages = [f"תנאי מספר {n} שהמציע חייב לקיים" for n in range(1, 6)]
    result = find(FakeProvider(Items=too_long), library, *pages)
    assert [i.source.page for i in result.items] == [1, 2, 3, 4, 5]


def test_pages_without_a_usable_answer_or_budget_are_not_read(library: Library) -> None:
    for provider, limit in ((FakeProvider(Items=lambda _: None), 1), (FakeProvider(Items=always()), 0.0001)):
        result = find(provider, library, "עמוד אחד", "עמוד שני", limit=limit)
        assert [(p.page, p.why) for p in result.pages_to_check] == [
            (1, PageProblem.NOT_READ),
            (2, PageProblem.NOT_READ),
        ]


def test_the_same_pages_are_paid_for_once(library: Library) -> None:
    provider = FakeProvider(Items=always(item(1, SOFTWARE)))
    first, second = find(provider, library, SOFTWARE), find(provider, library, SOFTWARE)
    assert len(provider.asked) == 1
    assert first.items[0].source == second.items[0].source


def test_two_requirements_of_one_sentence_are_one_condition(library: Library) -> None:
    age = {"comparison": "years_in_business", "at_least": 5, "years": []}
    provider = FakeProvider(Items=always(item(1, SOFTWARE, measure=age), item(1, SOFTWARE) | {"summary": "ועוד דרישה"}))
    [found] = find(provider, library, SOFTWARE).items
    assert found.summary.endswith("ועוד דרישה")
    assert found.measure.comparison == "none"
