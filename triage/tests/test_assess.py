import asyncio
from datetime import date
from typing import Any

import pytest
from conftest import BOOKLET, COMPANY, FakeProvider, models_for

from triage.assess import assess, compare, count_from
from triage.conditions import Comparison, Found, Kind, Measure
from triage.contract import CardRequest, Company, Source, Status
from triage.documents import Part, ReadDocument
from triage.library import Library
from triage.models import OpenAIProvider


def condition(quote: str, comparison: Comparison = Comparison.NONE, at_least: float = 0, *years: int) -> Found:
    part = Part(1, quote)
    source = Source(document_id="A1", quote=quote, page=1, section=None)
    measure = Measure(comparison=comparison, at_least=at_least, years=list(years))
    return Found(Kind.CONDITION, quote, source, measure, ReadDocument(BOOKLET, [part]), part, 0)


EACH = Comparison.TURNOVER_EACH_YEAR
AVERAGE = Comparison.TURNOVER_AVERAGE
YEARS = "בכל אחת מהשנים 2023, 2024 ו-2025"


@pytest.mark.parametrize(
    ("found", "expected"),
    [
        # Founded in 2018, so in 2026 it is 7 or 8 years old. Old enough can still be too short in the field.
        (condition("פעיל 5 שנים", Comparison.YEARS_IN_BUSINESS, 5), None),
        (condition("פעיל 8 שנים", Comparison.YEARS_IN_BUSINESS, 8), None),
        (condition("פעיל 9 שנים", Comparison.YEARS_IN_BUSINESS, 9), Status.UNMET),
        (condition(f"2,000,000 {YEARS}", EACH, 2e6, 2023, 2024, 2025), Status.MET),
        (condition(f"3,000,000 {YEARS}", EACH, 3e6, 2023, 2024, 2025), Status.UNMET),
        (condition("3 מיליון בממוצע בשנים 2023-2025", AVERAGE, 3e6, 2023, 2024, 2025), Status.MET),
        (condition("2 מיליון בשנים 2022-2023", EACH, 2e6, 2022, 2023), Status.UNKNOWN),
        # The model gave a number or years that the quote does not have, so a model has to judge.
        (condition("פעיל 9 שנים", Comparison.YEARS_IN_BUSINESS, 5), None),
        (condition(f"2,000,000 {YEARS}", EACH, 2e6, 2024, 2025), None),
        (condition("בעל רישיון קבלן"), None),
    ],
)
def test_code_compares_numbers_that_the_quote_states(found: Found, expected: Status | None) -> None:
    verdict = compare(found, COMPANY, 2026)
    assert (verdict and verdict.status) == expected


def test_a_missing_fact_is_unknown_and_named() -> None:
    empty = Company(id="e", founded_year=None, turnover=[], staff=[], certificates=[], projects=[], other=[])
    age = compare(condition("פעיל 5 שנים", Comparison.YEARS_IN_BUSINESS, 5), empty, 2026)
    turnover = compare(condition(f"2,000,000 {YEARS}", EACH, 2e6, 2023, 2024, 2025), empty, 2026)
    assert age and age.status is Status.UNKNOWN and age.missing_fact
    assert turnover and turnover.missing_fact == "מחזור החברה בשנים 2023, 2024, 2025"


def test_a_turnover_that_no_tender_would_ask_for_is_unknown() -> None:
    verdict = compare(condition("המחזור לשנת 2024 עולה על 2.9 ₪", EACH, 2.9, 2024), COMPANY, 2026)
    assert verdict and verdict.status is Status.UNKNOWN


@pytest.mark.parametrize("money", ["אירו", "Euro", "דולר", "$"])
def test_a_turnover_in_foreign_money_is_not_compared_with_shekels(money: str) -> None:
    verdict = compare(condition(f"turnover for 2024 of 1,000,000 {money}", EACH, 1e6, 2024), COMPANY, 2026)
    assert verdict and verdict.status is Status.UNKNOWN


def test_a_turnover_from_events_is_not_in_euros() -> None:
    verdict = compare(condition('מחזור של 90,000,000 ש"ח מהפקת אירועים בשנת 2024', EACH, 9e7, 2024), COMPANY, 2026)
    assert verdict and verdict.status is Status.UNMET


def test_periods_count_back_from_the_deadline() -> None:
    request = CardRequest(documents=[BOOKLET], company=COMPANY, today="2026-12-26", deadline=None, max_cost_usd=1)
    assert count_from(request) == date(2026, 12, 26)
    # Already the next year in Israel.
    late = request.model_copy(update={"deadline": "2026-12-31T22:30:00.000Z"})
    assert count_from(late) == date(2027, 1, 1)


def test_a_booklet_with_many_conditions_fits_in_the_default_budget(library: Library) -> None:
    """With the prices and the usual length of answers of the real model, after $0.03 for reading."""

    class Priced(FakeProvider):
        choices = OpenAIProvider.choices
        cost = 0.012

    def all_met(data: dict[str, Any]) -> object:
        return {"judgments": [judgment("met", "staff_1", number=c["number"]) for c in data["conditions"]]}

    quote = "המציע מעסיק עשרה מפתחים בעלי ניסיון. " * 7
    found = [condition(f"{n} {quote}") for n in range(20)]
    document = ReadDocument(BOOKLET, [f.part for f in found])
    request = CardRequest(documents=[BOOKLET], company=COMPANY, today="2026-12-26", deadline=None, max_cost_usd=0.15)
    models = models_for(Priced(Judgments=all_met), 0.15)

    async def run() -> list[Status]:
        await models.budget.set_aside(0.03)
        await models.budget.settle(0.03, 0.03)
        await library.add(models, [document])
        return [v.status for v in await assess(models, library, [document], request, found)]

    assert asyncio.run(run()) == [Status.MET] * 20


def judge(library: Library, *judgments: dict[str, Any], limit: float = 1) -> list[Status]:
    provider = FakeProvider(Judgments=lambda _: {"judgments": list(judgments)})
    found = condition("המציע מעסיק עשרה מפתחים")
    request = CardRequest(documents=[BOOKLET], company=COMPANY, today="2026-12-26", deadline=None, max_cost_usd=1)
    verdicts = asyncio.run(assess(models_for(provider, limit), library, [found.document], request, [found]))
    return [v.status for v in verdicts]


def judgment(status: str, *facts: str, number: int = 1) -> dict[str, Any]:
    return {"number": number, "status": status, "facts": list(facts), "reason": "כי כך", "missing_fact": None}


def test_a_yes_or_a_no_counts_only_with_facts_that_were_given(library: Library) -> None:
    assert judge(library, judgment("unmet", "staff_1")) == [Status.UNMET]


@pytest.mark.parametrize(
    "answers",
    [[judgment("met")], [judgment("met", "staff_1", "made_up")], [judgment("met", "staff_1", number=2)], []],
)
def test_anything_else_is_unknown(library: Library, answers: list[dict[str, Any]]) -> None:
    assert judge(library, *answers) == [Status.UNKNOWN]


def test_without_budget_it_is_unknown(library: Library) -> None:
    assert judge(library, judgment("met", "staff_1"), limit=0.00001) == [Status.UNKNOWN]
