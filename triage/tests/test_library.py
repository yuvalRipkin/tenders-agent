import asyncio

import pytest
from conftest import BOOKLET, FakeProvider, models_for

from triage import library as module
from triage.documents import Part, ReadDocument
from triage.library import Library, split
from triage.models import ProviderError


def test_a_request_that_stops_half_way_does_not_pay_again(library: Library, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "PASSAGES_A_CALL", 2)
    document = ReadDocument(BOOKLET, [Part(n, f"עמוד מספר {n} של החוברת") for n in range(1, 8)])
    provider = FakeProvider()
    embed = provider.embed

    async def fail_later(texts: list[str]) -> tuple[list[list[float]], float]:
        if len(provider.embedded) >= 4:
            raise TimeoutError
        return await embed(texts)

    monkeypatch.setattr(provider, "embed", fail_later)
    with pytest.raises(ProviderError):
        asyncio.run(library.add(models_for(provider), [document]))
    monkeypatch.setattr(provider, "embed", embed)
    asyncio.run(library.add(models_for(provider), [document]))
    assert provider.embedded == [p.text for p in document.parts]


def test_passages_overlap_and_lose_nothing() -> None:
    words = [f"מילה{n}" for n in range(1000)]
    passages = split(" ".join(words))
    assert set(" ".join(passages).split()) >= set(words)
    assert all(len(p) <= module.PASSAGE_CHARACTERS for p in passages)


def test_a_file_that_is_read_in_other_parts_is_searched_as_it_is_now(library: Library) -> None:
    models = models_for(FakeProvider())
    before = ReadDocument(BOOKLET, [Part(1, "פתיחה"), Part(2, "ניסיון של חמש שנים")])
    asyncio.run(library.add(models, [before]))
    now = ReadDocument(BOOKLET, [Part(1, "פתיחה וניסיון של חמש שנים")])
    asyncio.run(library.add(models, [now]))
    [[passage]] = asyncio.run(library.search(models, [now], ["ניסיון"], 3))
    assert (passage.part, passage.text) == (now.parts[0], now.parts[0].text)
