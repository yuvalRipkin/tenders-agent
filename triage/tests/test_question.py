import json
from pathlib import Path
from typing import Any

import pytest
from conftest import BOOKLET, FIXTURES, FakeProvider
from fastapi.testclient import TestClient

from triage.contract import Answer, QuestionRequest
from triage.server import create_app

GUARANTEE = 'ערבות הצעה בלתי מותנית על סך 50,000 ש"ח'


def ask(tmp_path: Path, reply: object, question: str = "מה סכום הערבות הנדרשת?") -> tuple[Answer, FakeProvider]:
    provider = FakeProvider(Reply=lambda _: reply)
    request = QuestionRequest(documents=[BOOKLET], question=question, max_cost_usd=0.02)
    with TestClient(create_app(FIXTURES, tmp_path / "library.sqlite", lambda: provider)) as client:
        response = client.post("/question", json=json.loads(request.model_dump_json(by_alias=True)))
    return Answer.model_validate(response.json()), provider


def test_answers_with_the_quote_and_its_page(tmp_path: Path) -> None:
    # The number of the passage is wrong, and code finds the right one.
    answer, provider = ask(tmp_path, {"answer": '50,000 ש"ח', "quotes": [{"passage": 99, "quote": GUARANTEE}]})
    assert answer.answer == '50,000 ש"ח'
    assert [(s.page, s.quote) for s in answer.sources] == [(4, GUARANTEE)]
    # The answer may be on the scanned page, so it is named.
    assert [(p.page, p.why) for p in answer.pages_to_check] == [(6, "no_text")]
    [(_, data)] = provider.asked
    assert any(GUARANTEE in p["text"] for p in data["passages"][:3])


@pytest.mark.parametrize(
    "reply",
    [
        {"answer": "כן", "quotes": []},
        {"answer": "כן", "quotes": [{"passage": 1, "quote": "משפט שאינו נמצא באף מסמך של המכרז"}]},
        {"answer": None, "quotes": [{"passage": 1, "quote": GUARANTEE}]},
        None,
    ],
)
def test_without_a_real_quote_there_is_no_answer(tmp_path: Path, reply: Any) -> None:
    answer, _ = ask(tmp_path, reply)
    assert (answer.answer, answer.sources) == (None, [])


def test_words_that_nothing_shares_still_find_no_error(tmp_path: Path) -> None:
    answer, _ = ask(tmp_path, {"answer": None, "quotes": []}, question='?? " OR (')
    assert answer.answer is None
