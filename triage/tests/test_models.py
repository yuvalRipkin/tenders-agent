import asyncio
import json
from collections.abc import Callable
from typing import Any

import httpx2 as httpx
import openai
import pytest
from pydantic import BaseModel, ConfigDict

from triage import models as module
from triage.models import Budget, BudgetReachedError, Models, OpenAIProvider, ProviderError, Question, Tier


class Shape(BaseModel):
    model_config = ConfigDict(extra="forbid")
    yes: bool


QUESTION = Question(Tier.CHEAP, "Ours", "Theirs", Shape, 100)


def connect(answer: Callable[[httpx.Request], httpx.Response], limit: float = 1) -> Models:
    http = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    return Models(OpenAIProvider(openai.AsyncOpenAI(api_key="none", http_client=http, max_retries=0)), Budget(limit))


def reply(text: str = '{"yes": true}', status: str = "completed") -> httpx.Response:
    usage = {
        "input_tokens": 1_000_000, "output_tokens": 1_000_000, "total_tokens": 2_000_000,
        "input_tokens_details": {"cached_tokens": 500_000}, "output_tokens_details": {"reasoning_tokens": 0},
    }  # fmt: skip
    message = {"type": "message", "id": "m", "role": "assistant", "status": "completed",
               "content": [{"type": "output_text", "text": text, "annotations": []}]}  # fmt: skip
    body = {"id": "r", "object": "response", "created_at": 0, "model": "m", "status": status, "output": [message],
            "usage": usage, "parallel_tool_calls": False, "tool_choice": "auto", "tools": []}  # fmt: skip
    return httpx.Response(200, json=body)


def test_asks_for_the_shape_and_counts_the_cost() -> None:
    sent: list[Any] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return reply()

    models = connect(answer)
    assert asyncio.run(models.ask(QUESTION)) == Shape(yes=True)
    assert models.budget.spent_usd == pytest.approx(0.05 + 0.005 + 0.5)
    [body] = sent
    assert body["store"] is False
    assert body["instructions"] == "Ours"
    assert body["text"]["format"]["schema"]["additionalProperties"] is False


@pytest.mark.parametrize("response", [reply("{}"), reply("not JSON"), reply(status="incomplete")])
def test_an_unusable_answer_is_none_and_paid(response: httpx.Response) -> None:
    models = connect(lambda _: response)
    assert asyncio.run(models.ask(QUESTION)) is None
    assert models.budget.spent_usd > 0


def test_a_call_that_could_pass_the_budget_is_not_sent() -> None:
    models = connect(lambda _: pytest.fail("sent"), limit=0.0001)
    with pytest.raises(BudgetReachedError):
        asyncio.run(models.ask(QUESTION))
    assert models.budget.spent_usd == 0


@pytest.mark.parametrize(("status", "is_paid"), [(400, False), (401, False), (500, True)])
def test_a_failed_call_is_counted_unless_it_was_refused(status: int, is_paid: bool) -> None:
    models = connect(lambda _: httpx.Response(status, json={"error": {"message": "a secret detail"}}))
    with pytest.raises(ProviderError) as failure:
        asyncio.run(models.ask(QUESTION))
    assert (models.budget.spent_usd > 0) == is_paid
    assert "secret" not in str(failure.value)


def test_waits_when_the_provider_is_busy_but_not_without_credit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "WAITS_SECONDS", (0, 0))
    calls = []

    def busy_once(_: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(429, json={"error": {"code": "slow_down"}}) if len(calls) == 1 else reply()

    assert asyncio.run(connect(busy_once).ask(QUESTION)) == Shape(yes=True)
    assert len(calls) == 2

    calls.clear()

    def no_credit(_: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(429, json={"error": {"code": "insufficient_quota"}})

    with pytest.raises(ProviderError):
        asyncio.run(connect(no_credit).ask(QUESTION))
    assert len(calls) == 1


def test_a_call_waits_for_room_that_calls_on_their_way_may_leave() -> None:
    async def run() -> list[str]:
        budget, order = Budget(1), list[str]()

        async def call(name: str, highest: float) -> None:
            await budget.set_aside(highest)
            order.append(f"{name} sent")
            await asyncio.sleep(0)
            await budget.settle(highest, 0.1)

        await asyncio.gather(call("first", 0.8), call("second", 0.8))
        with pytest.raises(BudgetReachedError):
            await budget.set_aside(0.9)
        assert budget.spent_usd == pytest.approx(0.2)
        return order

    assert asyncio.run(run()) == ["first sent", "second sent"]
