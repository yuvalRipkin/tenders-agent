"""Applies what later documents, such as answers to questions of bidders, change in the conditions."""

from dataclasses import dataclass
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from triage.conditions import Found
from triage.library import Library
from triage.models import DATA_RULE, BudgetReachedError, Models, ProviderError, Question, Tier, as_data

MAX_OUTPUT_TOKENS = 5_000


@dataclass(frozen=True)
class Current:
    """A condition as it stands after all documents."""

    condition: Found
    replaced: Found | None = None
    is_cancelled: bool = False


class _Effect(StrEnum):
    REPLACES = "replaces"
    CANCELS = "cancels"
    ADDS = "adds"
    NO_CHANGE = "no_change"
    UNCLEAR = "unclear"


class _Link(BaseModel):
    model_config = ConfigDict(extra="forbid")
    change: int
    condition: int | None
    effect: _Effect


class _Links(BaseModel):
    model_config = ConfigDict(extra="forbid")
    links: list[_Link]


INSTRUCTIONS = f"""You get the conditions of an Israeli government tender, and sentences of its later \
documents that may change them. text_before is what stands just before each one, such as the number of a \
paragraph, and also_before the same for other places that state the condition again. For each sentence, by \
its number, say what it does. When it changes several conditions, give one entry for each:

replaces: it sets a new version of one condition. Give the number of that condition.
cancels: it removes one condition completely. Give the number of that condition.
adds: it is a new condition by itself.
no_change: it keeps the conditions as they are, such as a refused request.
unclear: it changes something, and you cannot tell which condition, or it changes only a part of one.

{DATA_RULE}"""


async def apply(
    models: Models, library: Library, conditions: list[Found], changes: list[Found], also_at: dict[int, list[Found]]
) -> tuple[list[Current], list[Found]]:
    """The conditions as they stand, and the changes that could not be matched to one.

    `also_at`: other places that state a condition again, by its identity. A change can name one of those.
    """
    if not changes:
        return [Current(c) for c in conditions], []
    question = Question(
        tier=Tier.STRONG,
        instructions=INSTRUCTIONS,
        input=as_data({
            "conditions": [
                _shown(n, c) | {"also_before": [again.before for again in also_at.get(id(c), [])]}
                for n, c in enumerate(conditions, 1)
            ],
            "sentences": [_shown(n, c) for n, c in enumerate(changes, 1)],
        }),
        schema=_Links,
        max_output_tokens=MAX_OUTPUT_TOKENS,
    )  # fmt: skip
    try:
        answer = await library.ask(models, question)
    except (BudgetReachedError, ProviderError):
        # Everything before this is paid for. The changes are shown as unmatched.
        answer = None

    current = {id(c): Current(c) for c in conditions}
    added: list[Current] = []
    unmatched: list[Found] = []
    # Oldest first, so that the newest change is the one that stays.
    for number, change in sorted(enumerate(changes, 1), key=lambda pair: published(pair[1])):
        # One sentence can change several conditions.
        links = [link for link in answer.links if link.change == number] if answer else []
        is_clear = bool(links)
        for link in links:
            if link.effect is _Effect.NO_CHANGE:
                continue
            if link.effect is _Effect.ADDS:
                added.append(Current(change))
                continue
            place = (link.condition or 0) - 1
            target = conditions[place] if 0 <= place < len(conditions) else None
            # Code decides which document is later. Without both dates, nobody can tell.
            is_later = target is not None and "" < published(target) < published(change)
            if target is None or not is_later or link.effect is _Effect.UNCLEAR:
                is_clear = False
            else:
                is_cancelled = link.effect is _Effect.CANCELS
                current[id(target)] = Current(change, replaced=target, is_cancelled=is_cancelled)
        if not is_clear:
            unmatched.append(change)
    return [*current.values(), *added], unmatched


def published(found: Found) -> str:
    """When its document was published. Empty when nobody knows."""
    return found.document.document.published_at or ""


def _shown(number: int, found: Found) -> dict[str, object]:
    return {"number": number, "text_before": found.before, "quote": found.source.quote}
