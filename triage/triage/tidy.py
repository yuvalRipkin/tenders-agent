"""Puts in order what was found: each condition once, papers apart, and the serious risks first.

A real booklet states its conditions in one chapter, again in the offer form, and again in the declarations to
sign, beside dozens of papers that every bidder hands in. A card that lists all of it hides what decides.
"""

import re
from dataclasses import dataclass, field

from pydantic import BaseModel, ConfigDict

from triage.conditions import Comparison, Findings, Found, Kind
from triage.contract import Group
from triage.library import Library
from triage.models import DATA_RULE, BudgetReachedError, Models, ProviderError, Question, Tier, as_data
from triage.text import numbers

# Numbers in words that `numbers` does not know.
_LARGE = re.compile(r"עשרים|שלושים|ארבעים|חמישים|שי?שים|שבעים|שמונים|תשעים|מאה|מאתיים|מאות|אלפיים")
_DATE = re.compile(r"(?<![\d.])\d{1,2}[./]\d{1,2}[./](?:20\d\d|[23]\d)(?!\d|\.\d)")

MAX_OUTPUT_TOKENS = 6_000


@dataclass
class Tidy:
    """What a model said about the conditions, after the checks of code. By the identity of each condition."""

    conditions: list[Found]
    also_at: dict[int, list[Found]] = field(default_factory=dict)
    # Those that are not here decide.
    groups: dict[int, Group] = field(default_factory=dict)
    risks: list[Found] = field(default_factory=list)


class _Place(BaseModel):
    model_config = ConfigDict(extra="forbid")
    number: int
    # Earlier conditions that already ask for all of it.
    covered_by: list[int]
    group: Group


class _Order(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conditions: list[_Place]
    serious_risks: list[int]


INSTRUCTIONS = f"""You get the conditions and the risks that were found in the documents of one Israeli government \
tender, in the order of the documents. The same condition often stands in several places: the chapter of \
conditions, then the offer form where the bidder proves it, then a declaration, a table or an advertisement. \
Give an entry for every condition, in the same order.

covered_by: the numbers of the EARLIER conditions that together already ask for all that this one asks. Such as \
a paragraph of the offer form that states the experience of a role again, a declaration of the same turnover, \
or a general sentence whose details came before. Compare what is asked, not the words. Empty when it adds a \
requirement, amount, period, role or exception of its own.
group, one of:
- paper: a paper or formality that every ordinary registered business can hand in or declare: that it is \
registered, keeps books and reports to the tax authorities, was not convicted, employs people with \
disabilities by law, read the documents, has no conflict of interests, does not coordinate offers, and how to \
sign, print, fill in or upload the offer. Never experience, turnover, staff, customers, a product and what it \
can do, a guarantee, an amount to pay or commit, insurance, a licence or certificate of the field, a security \
clearance, or attending a meeting.
- described: what the bidder is asked to describe, detail or show about its methods, knowledge or plans, such as \
a question of the quality score, without a minimum that rejects an offer; or a duty of the winner after winning.
- decides: a minimum that a bidder, its team or its product must meet for the offer to be considered, a minimum \
score, and anything you are not sure about.

serious_risks: up to eight risks, the most serious first: large amounts, unlimited liability, or terms that \
differ from a usual government contract. {DATA_RULE}"""


async def tidy(models: Models, library: Library, findings: Findings) -> Tidy:
    """Without an answer everything stays as it was found, which is longer and not wrong."""
    conditions, risks = findings.of(Kind.CONDITION), findings.of(Kind.RISK)
    result = Tidy(conditions, risks=risks)
    if len(conditions) + len(risks) < 2:
        return result
    question = Question(
        tier=Tier.STRONG,
        instructions=INSTRUCTIONS,
        input=as_data({
            "conditions": [
                {"number": n, "page": c.part.number, "text": c.summary, "quote": c.source.quote}
                for n, c in enumerate(conditions, 1)
            ],
            "risks": [{"number": n, "text": r.summary} for n, r in enumerate(risks, 1)],
        }),
        schema=_Order,
        max_output_tokens=MAX_OUTPUT_TOKENS,
    )  # fmt: skip
    try:
        answer = await library.ask(models, question)
    except (BudgetReachedError, ProviderError):
        # The reading is paid for. A longer card is better than none.
        answer = None
    if answer is None:
        return result

    places = {place.number: place for place in answer.conditions}
    groups = {number: _group(c, places.get(number)) for number, c in enumerate(conditions, 1)}
    kept: dict[int, Found] = {}
    for number, condition in enumerate(conditions, 1):
        place = places.get(number)
        by = set(place.covered_by) if place else set()
        covering = [kept[n] for n in sorted(by) if n in kept]
        # A condition that decides does not disappear behind a paper.
        is_as_strong = groups[number] is not Group.DECIDES or any(groups[n] is Group.DECIDES for n in by if n in kept)
        if covering and len(covering) == len(by) and is_as_strong and _asks_nothing_new(condition, covering):
            for earlier in covering:
                result.also_at.setdefault(id(earlier), []).append(condition)
            continue
        kept[number] = condition
        if groups[number] is not Group.DECIDES:
            result.groups[id(condition)] = groups[number]
    result.conditions = list(kept.values())
    serious = [risks[n - 1] for n in dict.fromkeys(answer.serious_risks) if 0 < n <= len(risks)]
    result.risks = [*serious, *(r for r in risks if all(r is not s for s in serious))]
    return result


def _group(condition: Found, place: _Place | None) -> Group:
    """What code can compare with the company always decides, whatever a model calls it."""
    return place.group if place and condition.measure.comparison is Comparison.NONE else Group.DECIDES


def _asks_nothing_new(condition: Found, covering: list[Found]) -> bool:
    """What code can check of a repeat, because a model may be wrong and nobody would see it."""
    # A later document can state a condition again after an earlier one was changed.
    published = condition.document.document.published_at
    is_same_date = all(c.document.document.published_at == published for c in covering)
    # What code can compare must stay where code compares it.
    measure = condition.measure
    is_compared = measure.comparison is Comparison.NONE or any(c.measure == measure for c in covering)
    # "3 years" in one place and "5 years" in another.
    adds_no_number = amounts(condition.source.quote) <= {a for c in covering for a in amounts(c.source.quote)}
    return is_same_date and is_compared and adds_no_number


def amounts(quote: str) -> set[float | str]:
    """The numbers and dates that a quote states."""
    dates = {date.replace("/", ".") for date in _DATE.findall(quote)}
    # Without the numbers of paragraphs, such as 11.3.2.2, and of a list, which a PDF gives as ".2".
    rest = re.sub(r"\.?\d+(?:\.\d+){2,}|(?<!\S)\.\d{1,2}(?!\S)", " ", _DATE.sub(" ", quote))
    return numbers(rest) | dates | set(_LARGE.findall(quote))
