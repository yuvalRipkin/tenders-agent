"""Compares the company with each condition. Code compares numbers, and a stronger model judges the rest."""

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from triage.conditions import Comparison, Found
from triage.contract import CardRequest, Company, Status
from triage.documents import ReadDocument
from triage.library import Library
from triage.models import DATA_RULE, BudgetReachedError, Models, Question, Tier, as_data, run_all
from triage.text import numbers, years

# Small, because the highest cost of each call has to fit in what is left of the budget.
CONDITIONS_A_CALL = 4
PASSAGES_A_CONDITION = 2
# In shekels a year. No tender asks for less.
LEAST_TURNOVER = 10_000
# Whole words, because "אירועים" (events) starts like the euro.
FOREIGN_MONEY = re.compile(r"(?i)\b[בהול]?(?:אירו|יורו|דולר(?:ים)?|ליש\"ט)\b|\b(?:euros?|eur|dollars?|usd)\b|[€$£]")
MAX_OUTPUT_TOKENS = 3_500


@dataclass(frozen=True)
class Verdict:
    status: Status
    reason: str
    missing_fact: str | None = None


def facts(company: Company) -> dict[str, str]:
    """Each fact with a name, so that a judgment can say what it relies on."""
    result: dict[str, str] = {}
    if company.founded_year is not None:
        result["founded"] = f"Founded in {company.founded_year}"
    for t in company.turnover:
        result[f"turnover_{t.year}"] = f"Turnover in {t.year}: {t.nis:,.0f} NIS"
    for i, s in enumerate(company.staff, 1):
        result[f"staff_{i}"] = f"Staff: {s.count} x {s.role}" + (f" ({s.detail})" if s.detail else "")
    for i, c in enumerate(company.certificates, 1):
        result[f"certificate_{i}"] = f"Certificate: {c}"
    for i, p in enumerate(company.projects, 1):
        value = f", {p.nis:,.0f} NIS" if p.nis is not None else ""
        period = f"{p.from_year} to {p.to_year or 'today'}"
        result[f"project_{i}"] = f"Project for {p.customer} ({p.customer_type}), {period}{value}: {p.description}"
    for i, o in enumerate(company.other, 1):
        result[f"other_{i}"] = o
    return result


class _Judged(StrEnum):
    MET = "met"
    UNMET = "unmet"
    UNKNOWN = "unknown"


class _Judgment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    number: int
    facts: list[str]
    reason: str
    status: _Judged
    missing_fact: str | None


class _Judgments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    judgments: list[_Judgment]


INSTRUCTIONS = f"""You compare a company with the conditions of an Israeli government tender. For each \
condition you get its quote, and passages of the same documents that may explain it, such as definitions.

For each condition, in Hebrew:
- facts: the names of the facts of the company that you rely on. Use only facts from the list.
- reason: one or two short sentences that compare the condition with those facts.
- status: met only when the facts show that the whole condition holds, with every number, period and kind of \
customer in it. unmet only when a fact shows that it does not hold. A fact that is not in the list is \
unknown, and never a no. Answer unknown also for a paper that the bidder still has to hand in, such as a \
guarantee, a signed form or a certificate that is not in the list, and when the condition is only for some \
bidders or one part of the tender.
- missing_fact: when unknown, what the company should find out or prepare, in a few words. Otherwise null.

Judge every condition by its number. {DATA_RULE}"""


async def assess(
    models: Models,
    library: Library,
    documents: list[ReadDocument],
    request: CardRequest,
    conditions: list[Found],
) -> list[Verdict]:
    """One verdict for each condition, in the same order."""
    verdicts: list[Verdict | None] = [compare(c, request.company, count_from(request).year) for c in conditions]
    left = [i for i, verdict in enumerate(verdicts) if verdict is None]
    groups = [left[i : i + CONDITIONS_A_CALL] for i in range(0, len(left), CONDITIONS_A_CALL)]
    judged = await run_all(
        [_judge(models, library, documents, request, [conditions[i] for i in group]) for group in groups]
    )
    for group, answers in zip(groups, judged, strict=True):
        for index, verdict in zip(group, answers, strict=True):
            verdicts[index] = verdict
    return [v or not_judged() for v in verdicts]


def count_from(request: CardRequest) -> date:
    """The day that periods in conditions count back from: the deadline, or today when there is none."""
    if request.deadline is None:
        return date.fromisoformat(request.today)
    # The date in Israel. Summer time moves only the hour before midnight, which no deadline has.
    return (datetime.fromisoformat(request.deadline) + timedelta(hours=2)).date()


def not_judged() -> Verdict:
    return Verdict(Status.UNKNOWN, "התנאי לא נבדק מול נתוני החברה.")


def compare(condition: Found, company: Company, year: int) -> Verdict | None:
    """The verdict on a condition that is only a number. Null when a model has to judge.

    The model that read the condition gave the number, so it counts only when the quote states it too.
    """
    measure, quote = condition.measure, condition.source.quote
    if measure.at_least <= 0 or measure.at_least not in numbers(quote):
        return None
    if measure.comparison == Comparison.YEARS_IN_BUSINESS:
        if company.founded_year is None:
            return Verdict(Status.UNKNOWN, "שנת הייסוד של החברה לא ידועה.", "שנת הייסוד של החברה")
        # Only the year is known, so this is the most it can be. An old enough company is not a yes:
        # the condition may ask for years in one field, so that is left to a model.
        if year - company.founded_year < measure.at_least:
            return Verdict(Status.UNMET, f"נדרשות {measure.at_least:g} שנים, והחברה נוסדה ב-{company.founded_year}.")
        return None
    if measure.comparison in (Comparison.TURNOVER_EACH_YEAR, Comparison.TURNOVER_AVERAGE):
        if FOREIGN_MONEY.search(quote):
            return Verdict(Status.UNKNOWN, "הסכום הוא במטבע זר, והמחזור של החברה ידוע בשקלים.")
        if measure.at_least < LEAST_TURNOVER:
            # A real form says "2.9 ₪" where the booklet asks for 2.9 million. Every company would meet that.
            return Verdict(Status.UNKNOWN, "הסכום שכתוב במסמך נמוך מדי למחזור. ייתכן שחסרה בו מילה כמו מיליון.")
        wanted = sorted(set(measure.years))
        if not wanted or set(wanted) != years(quote):
            return None
        known = {t.year: t.nis for t in company.turnover}
        amounts = [known[y] for y in wanted if y in known]
        missing = [str(y) for y in wanted if y not in known]
        each = measure.comparison == Comparison.TURNOVER_EACH_YEAR
        text = f'נדרש מחזור של {measure.at_least:,.0f} ש"ח {"בכל שנה" if each else "בממוצע"}. מחזור החברה: ' + (
            ", ".join(f"{y}: {known[y]:,.0f}" for y in wanted if y in known) or "לא ידוע"
        )
        if each and any(a < measure.at_least for a in amounts):
            return Verdict(Status.UNMET, text)
        if missing:
            return Verdict(Status.UNKNOWN, text, f"מחזור החברה בשנים {', '.join(missing)}")
        value = min(amounts) if each else sum(amounts) / len(amounts)
        return Verdict(Status.MET if value >= measure.at_least else Status.UNMET, text)
    return None


async def _judge(
    models: Models,
    library: Library,
    documents: list[ReadDocument],
    request: CardRequest,
    conditions: list[Found],
) -> list[Verdict | None]:
    known = facts(request.company)
    try:
        passages = await library.search(models, documents, [c.summary for c in conditions], PASSAGES_A_CONDITION)
        answer = await library.ask(
            models,
            Question(
                tier=Tier.STRONG,
                instructions=INSTRUCTIONS,
                input=as_data({
                    # The same for every day until the deadline, so that a second card costs nothing.
                        "count_periods_back_from": count_from(request).isoformat(),
                    "facts_of_the_company": known,
                    "conditions": [
                        {"number": n, "quote": c.source.quote, "passages": [p.text for p in found]}
                        for n, (c, found) in enumerate(zip(conditions, passages, strict=True), 1)
                    ],
                }),
                schema=_Judgments,
                max_output_tokens=MAX_OUTPUT_TOKENS,
            ),
        )  # fmt: skip
    except BudgetReachedError:
        return [None] * len(conditions)
    by_number = {j.number: j for j in answer.judgments} if answer else {}
    return [_checked(by_number.get(n), known) for n in range(1, len(conditions) + 1)]


def _checked(judgment: _Judgment | None, known: dict[str, str]) -> Verdict | None:
    if judgment is None or not judgment.reason.strip():
        return None
    status = Status(judgment.status)
    missing = (judgment.missing_fact or "").strip() or None
    if status is Status.UNKNOWN:
        return Verdict(status, judgment.reason, missing)
    # A yes or a no has to rely on facts that were given.
    if not judgment.facts or not set(judgment.facts) <= known.keys():
        return Verdict(Status.UNKNOWN, "אין נתון על החברה שמראה אם התנאי מתקיים.", missing)
    return Verdict(status, judgment.reason)
