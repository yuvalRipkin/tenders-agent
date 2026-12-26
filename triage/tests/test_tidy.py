"""What code allows a model to put together. The fake document has one page for each condition."""

import asyncio
from dataclasses import replace

from conftest import FakeProvider, models_for

from triage import changes
from triage.conditions import NOT_A_NUMBER, Comparison, Findings, Found, Kind, Measure
from triage.contract import Document, Group
from triage.documents import Part, ReadDocument
from triage.library import Library
from triage.models import ProviderError
from triage.tidy import Tidy, tidy


def findings(*quotes: str, kind: Kind = Kind.CONDITION) -> Findings:
    document = ReadDocument(Document(id="A", name="x", file="x.pdf", published_at=None), "f", [])
    parts = [Part(n, q) for n, q in enumerate(quotes, 1)]
    return Findings([Found(kind, p.text, document.source(p, p.text), NOT_A_NUMBER, document, p, 0) for p in parts])


def run(library: Library, found: Findings, order: object) -> Tidy:
    return asyncio.run(tidy(models_for(FakeProvider(Order=lambda _: order)), library, found))


def pages(items: list[Found]) -> list[int]:
    return [i.part.number for i in items]


def covered(*by: list[int]) -> dict[str, object]:
    conditions = [{"number": n, "covered_by": b, "group": "decides"} for n, b in enumerate(by, 1)]
    return {"conditions": conditions, "serious_risks": []}


def test_a_repeat_is_named_beside_the_conditions_that_cover_it(library: Library) -> None:
    found = findings("4.3.1 ניסיון של 3 שנים", "ניהול 2 פרויקטים", "11.3.2.2 .1 ניסיון של שלוש שנים וניהול 2 פרויקטים")
    result = run(library, found, covered([], [], [1, 2]))
    assert pages(result.conditions) == [1, 2]
    assert [pages(result.also_at[id(c)]) for c in result.conditions] == [[3], [3]]


def test_another_amount_or_a_later_or_unknown_condition_never_hides_one(library: Library) -> None:
    found = findings("ניסיון של 3 שנים", "ניסיון של 5 שנים", "מחזור שנתי", "רישום כדין")
    result = run(library, found, covered([2], [1], [9], [3, 9]))
    assert pages(result.conditions) == [1, 2, 3, 4]
    assert result.also_at == {}


def test_no_risk_is_dropped_when_the_serious_ones_come_first(library: Library) -> None:
    result = run(library, findings("א", "ב", "ג", kind=Kind.RISK), covered() | {"serious_risks": [3, 3, 8]})
    assert pages(result.risks) == [3, 1, 2]


def test_everything_stays_when_the_model_gives_no_answer(library: Library) -> None:
    result = run(library, findings("ניסיון של 3 שנים", "ניסיון של 3 שנים"), None)
    assert pages(result.conditions) == [1, 2]


def test_another_date_or_a_large_number_in_words_never_hides_one(library: Library) -> None:
    found = findings("בתוקף עד 31.12.2026", "בתוקף עד 31.3.2027", "עשרה עובדים", "עשרים עובדים")
    result = run(library, found, covered([], [1], [], [3]))
    assert pages(result.conditions) == [1, 2, 3, 4]


def test_a_requirement_that_code_compares_stays_and_decides(library: Library) -> None:
    turnover = Measure(comparison=Comparison.TURNOVER_EACH_YEAR, at_least=2_000_000, years=[2024])
    found = findings("ניסיון ומחזור של 2,000,000 בשנת 2024", "מחזור של 2,000,000 בשנת 2024")
    found.items[1] = replace(found.items[1], measure=turnover)
    order = covered([], [1])
    order["conditions"] = [
        {"number": 1, "covered_by": [], "group": "decides"},
        {"number": 2, "covered_by": [1], "group": "described"},
    ]
    result = run(library, found, order)
    assert pages(result.conditions) == [1, 2]
    assert result.groups == {}


def test_what_decides_does_not_disappear_behind_a_paper(library: Library) -> None:
    order = covered([], [1])
    order["conditions"] = [
        {"number": 1, "covered_by": [], "group": "paper"},
        {"number": 2, "covered_by": [1], "group": "decides"},
    ]
    result = run(library, findings("רישום כדין", "רישיון בתוקף"), order)
    assert pages(result.conditions) == [1, 2]
    assert list(result.groups.values()) == [Group.PAPER]


def test_a_later_document_that_states_it_again_is_not_a_repeat(library: Library) -> None:
    found = findings("תעודת ISO", "תעודת ISO")
    later = replace(found.items[1].document, document=Document(id="B", name="y", file="y.pdf", published_at="2026"))
    found.items[1] = replace(found.items[1], document=later)
    assert pages(run(library, found, covered([], [1])).conditions) == [1, 2]


def test_a_failure_of_the_provider_does_not_lose_what_was_found(library: Library) -> None:
    def fail(_: object) -> object:
        raise ProviderError("APITimeoutError")

    models = models_for(FakeProvider(Order=fail))
    result = asyncio.run(tidy(models, library, findings("א", "ב")))
    assert pages(result.conditions) == [1, 2]


def test_a_change_can_name_the_paragraph_of_a_repeat(library: Library) -> None:
    [first, again] = findings("תעודת ISO", "תעודת ISO").items
    again = replace(again, part=Part(2, "11.3.2 תעודת ISO"), offset=7)
    [change] = findings("סעיף 11.3.2 מבוטל", kind=Kind.CHANGE).items
    provider = FakeProvider(Links=lambda _: {"links": []})
    asyncio.run(changes.apply(models_for(provider), library, [first], [change], {id(first): [again]}))
    [(_, asked)] = provider.asked
    assert [c["also_before"] for c in asked["conditions"]] == [["11.3.2 "]]
