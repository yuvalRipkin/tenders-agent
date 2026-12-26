"""Ask a tender: answers a question from the documents only, with quotes that code checked."""

from pathlib import Path

from pydantic import BaseModel, ConfigDict

from triage.contract import Answer, QuestionRequest, Source
from triage.library import Library, Passage
from triage.models import DATA_RULE, Models, Question, Tier, as_data
from triage.text import find_quote
from triage.tools import read_all, unread_pages

PASSAGES = 10
MAX_OUTPUT_TOKENS = 3_000


class _Quote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    passage: int
    quote: str


class _Reply(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quotes: list[_Quote]
    answer: str | None


INSTRUCTIONS = f"""You answer a question about an Israeli government tender, only from the given passages of \
its documents.

- quotes: the words that hold the answer, exactly as they are in the passage, one to three sentences each.
- answer: short, and only what the quotes say. Write it in the language of the question, also when the \
documents are in another one. When a later document \
changes an earlier one, answer by the later one and say what changed. An alternative \
(לחילופין) stands beside the earlier rule and does not replace it, so give both. Null when the passages do not answer \
the question.

{DATA_RULE}"""


async def answer_question(request: QuestionRequest, models: Models, library: Library, folder: Path) -> Answer:
    documents, unread = await read_all(request.documents, folder)
    await library.add(models, documents)
    [passages] = await library.search(models, documents, [request.question], PASSAGES)
    reply = None
    if passages:
        numbered = [
            {
                "number": n,
                "document": p.document.document.name,
                "published": p.document.document.published_at,
                "text": p.text,
            }
            for n, p in enumerate(passages, 1)
        ]
        reply = await library.ask(
            models,
            Question(
                tier=Tier.CHEAP,
                instructions=INSTRUCTIONS,
                input=as_data({"question": request.question, "passages": numbered}),
                schema=_Reply,
                max_output_tokens=MAX_OUTPUT_TOKENS,
            ),
        )
    sources = _sources(reply, passages)
    answer = reply.answer.strip() if reply and reply.answer else None
    # An answer without a quote that is really there is not an answer from the documents.
    found = bool(answer and sources)
    return Answer(
        answer=answer if found else None,
        sources=sources if found else [],
        pages_to_check=unread_pages(documents),
        unread_documents=unread,
        cost_usd=models.budget.spent_usd,
    )


def _sources(reply: _Reply | None, passages: list[Passage]) -> list[Source]:
    sources: list[Source] = []
    for item in reply.quotes if reply else []:
        named = passages[item.passage - 1 : item.passage] if item.passage > 0 else []
        for passage in [*named, *passages]:
            quote = find_quote(passage.text, item.quote)
            if quote:
                source = passage.document.source(passage.part, quote)
                if source not in sources:
                    sources.append(source)
                break
    return sources
