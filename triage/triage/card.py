"""The tender card: every condition with its quote, how the company stands, and a recommendation."""

from pathlib import Path

from triage import assess, changes, conditions
from triage.changes import Current
from triage.conditions import Found, Kind
from triage.contract import (
    Card,
    CardRequest,
    Condition,
    Group,
    PageProblem,
    PageToCheck,
    Point,
    Recommendation,
    Status,
    UnreadDocument,
)
from triage.library import Library
from triage.models import BudgetReachedError, Models
from triage.tidy import Tidy, tidy
from triage.tools import read_all


async def make_card(request: CardRequest, models: Models, library: Library, folder: Path) -> Card:
    documents, unread = await read_all(request.documents, folder)
    findings = await conditions.find(models, library, documents)
    tidied = await tidy(models, library, findings)
    current, unmatched = await changes.apply(
        models, library, tidied.conditions, findings.of(Kind.CHANGE), tidied.also_at
    )
    active = [c for c in current if not c.is_cancelled and id(c.condition) not in tidied.groups]
    try:
        await library.add(models, documents)
    except BudgetReachedError:
        verdicts = [assess.compare(c.condition, request.company, assess.count_from(request).year) for c in active]
        judged = [v or assess.not_judged() for v in verdicts]
    else:
        judged = await assess.assess(models, library, documents, request, [c.condition for c in active])
    by_condition = {id(c): v for c, v in zip(active, judged, strict=True)}
    shown = [_condition(c, by_condition.get(id(c)), tidied) for c in current]
    return Card(
        recommendation=recommend(shown, unmatched, findings.pages_to_check, unread),
        conditions=shown,
        criteria=_points(findings.of(Kind.CRITERION)),
        risks=_points(tidied.risks),
        unmatched_changes=_points(unmatched),
        pages_to_check=findings.pages_to_check,
        unread_documents=unread,
        pages=sum(len(d.parts) for d in documents),
        cost_usd=models.budget.spent_usd,
    )


def recommend(
    shown: list[Condition], unmatched: list[Found], pages: list[PageToCheck], unread: list[UnreadDocument]
) -> Recommendation:
    """Set by code. `go` needs every condition met and every page read."""
    statuses = {c.status for c in shown}
    if Status.UNMET in statuses:
        return Recommendation.NO
    # Words alone are a hint for the reader. They stand on many pages that hold no condition.
    unread_pages = [p for p in pages if p.why is not PageProblem.WORDS_ONLY]
    if Status.MET not in statuses or Status.UNKNOWN in statuses or unmatched or unread_pages or unread:
        return Recommendation.CHECK_FIRST
    return Recommendation.GO


def _condition(current: Current, verdict: assess.Verdict | None, tidied: Tidy) -> Condition:
    original = current.replaced or current.condition
    group = tidied.groups.get(id(current.condition), Group.DECIDES)
    if group is not Group.DECIDES and not current.is_cancelled:
        verdict = assess.Verdict(Status.UNKNOWN, "לא הושווה לחברה.")
    return Condition(
        requirement=current.condition.summary,
        source=current.condition.source,
        status=verdict.status if verdict else Status.CANCELLED,
        reason=verdict.reason if verdict else "התנאי בוטל במסמך מאוחר יותר.",
        missing_fact=verdict.missing_fact if verdict else None,
        replaced=current.replaced.source if current.replaced else None,
        also_at=[c.source for c in tidied.also_at.get(id(original), [])],
        group=group,
    )


def _points(found: list[Found]) -> list[Point]:
    return [Point(text=f.summary, source=f.source) for f in found]
