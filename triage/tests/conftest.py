"""Tests never reach the network: a connection could be a paid call."""

import json
import re
import socket
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from triage.contract import Company, Document, Project, StaffGroup, YearTurnover
from triage.library import Library
from triage.models import Budget, Choice, Models, Question, Reply, Tier

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(autouse=True)
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*_: object) -> None:
        raise RuntimeError("Network access is blocked in tests. Use a fake model.")

    for name in ("connect", "connect_ex"):
        monkeypatch.setattr(socket.socket, name, blocked)


type Script = Callable[[dict[str, Any]], object]


class FakeProvider:
    """Answers by the name of the answer format. Two texts are near when they share words."""

    choices = {tier: Choice(f"fake-{tier}", "low", 1, 1, 1, 1) for tier in Tier}  # noqa: RUF012
    embedding_model = "fake-embedding"
    embedding_price = 0.02
    cost = 0.001

    def __init__(self, **scripts: Script) -> None:
        self.scripts = scripts
        self.asked: list[tuple[str, dict[str, Any]]] = []
        self.embedded: list[str] = []

    async def ask(self, question: Question[Any]) -> Reply:
        name, data = question.schema.__name__.strip("_"), json.loads(question.input)
        self.asked.append((name, data))
        answer = self.scripts[name](data)
        return Reply(None if answer is None else json.dumps(answer), self.cost)

    async def embed(self, texts: list[str]) -> tuple[list[list[float]], float]:
        self.embedded += texts
        return [self._vector(t) for t in texts], 0.0001

    @staticmethod
    def _vector(text: str) -> list[float]:
        vector = [0.0] * 64
        for word in re.findall(r"\w{3,}", text):
            vector[sum(map(ord, word)) % 64] += 1
        return vector

    def is_free(self, error: Exception) -> bool:
        return False

    def is_busy(self, error: Exception) -> bool:
        return False


def models_for(provider: FakeProvider, limit: float = 1) -> Models:
    return Models(provider, Budget(limit))


@pytest.fixture
def library() -> Library:
    return Library(":memory:")


BOOKLET = Document(id="A1", name="חוברת המכרז", file="booklet.pdf", published_at="2026-12-01T08:00:00.000Z")
ANSWERS = Document(id="B2", name="מענה לשאלות הבהרה", file="answers.pdf", published_at="2026-12-20T08:00:00.000Z")

COMPANY = Company(
    id="example",
    founded_year=2018,
    turnover=[YearTurnover(year=y, nis=n) for y, n in ((2023, 2_400_000), (2024, 3_100_000), (2025, 3_600_000))],
    staff=[StaffGroup(role="מפתחי תוכנה", count=8, detail="ניסיון של ארבע שנים לפחות")],
    certificates=["ISO 9001"],
    projects=[
        Project(
            customer="עיריית הדוגמה",
            customer_type="רשות מקומית",
            from_year=2024,
            to_year=2025,
            nis=650_000,
            description="אתר לניהול פניות",
        )
    ],
    other=[],
)

NO_MEASURE = {"comparison": "none", "at_least": 0, "years": []}


def item(page: int, quote: str, kind: str = "condition", measure: object = NO_MEASURE) -> dict[str, object]:
    return {"kind": kind, "page": page, "quote": quote, "summary": f"סיכום: {quote[:30]}", "measure": measure}
