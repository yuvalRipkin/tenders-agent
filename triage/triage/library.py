"""What was read and paid for once: passages that can be searched, and answers of models.

One SQLite file, which holds only what can be made again from the documents. Deleting it is safe.
"""

import hashlib
import math
import re
import sqlite3
from array import array
from dataclasses import dataclass
from pathlib import Path

from pydantic import BaseModel

from triage.documents import Part, ReadDocument
from triage.models import Models, Question

# Kept together, because the first real booklets may change them.
PASSAGE_CHARACTERS = 900
OVERLAP_CHARACTERS = 200
PASSAGES_A_CALL = 64
# Change it when passages are made in another way, so that old ones are not used.
VERSION = "1"

_TABLES = """
CREATE TABLE IF NOT EXISTS passages (
  id INTEGER PRIMARY KEY,
  document TEXT NOT NULL,
  part INTEGER NOT NULL,
  text TEXT NOT NULL,
  vector BLOB NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS passages_by_document ON passages (document);
-- Parts of three letters, because Hebrew joins words such as "the" and "in" to the next word.
CREATE VIRTUAL TABLE IF NOT EXISTS passage_words USING fts5 (
  text, content = 'passages', content_rowid = 'id', tokenize = 'trigram'
);
CREATE TABLE IF NOT EXISTS answers (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
"""


@dataclass(frozen=True)
class Passage:
    document: ReadDocument
    part: Part
    text: str


class Library:
    def __init__(self, file: Path | str) -> None:
        self._db = sqlite3.connect(file)
        self._db.executescript(_TABLES)

    def close(self) -> None:
        self._db.close()

    async def ask[T: BaseModel](self, models: Models, question: Question[T]) -> T | None:
        """Asks a model, or takes the answer from the last time that exactly this was asked."""
        choice = models.provider.choices[question.tier]
        parts = (
            choice.model,
            choice.effort,
            question.instructions,
            question.input,
            str(question.schema.model_json_schema()),
        )
        key = _hash("\0".join(parts))
        row = self._db.execute("SELECT value FROM answers WHERE key = ?", (key,)).fetchone()
        if row:
            return question.schema.model_validate_json(row[0])
        answer = await models.ask(question)
        if answer is not None:
            with self._db:
                self._db.execute("INSERT OR REPLACE INTO answers VALUES (?, ?)", (key, answer.model_dump_json()))
        return answer

    async def add(self, models: Models, documents: list[ReadDocument]) -> None:
        """Makes the documents ready for `search`. Those that are ready cost nothing."""
        for document in documents:
            key = self._key(models, document)
            passages = [(p.number, text) for p in document.parts for text in split(p.text)]
            [saved] = self._db.execute("SELECT count(*) FROM passages WHERE document = ?", (key,)).fetchone()
            # Saved after each call, so that a request that stops half way does not pay again.
            for start in range(saved, len(passages), PASSAGES_A_CALL):
                batch = passages[start : start + PASSAGES_A_CALL]
                vectors = await models.embed([text for _, text in batch])
                with self._db:
                    for (part, text), vector in zip(batch, vectors, strict=True):
                        row = (key, part, text, array("f", vector).tobytes())
                        added = self._db.execute(
                            "INSERT INTO passages (document, part, text, vector) VALUES (?, ?, ?, ?)", row
                        )
                        self._db.execute(
                            "INSERT INTO passage_words (rowid, text) VALUES (?, ?)", (added.lastrowid, text)
                        )

    async def search(
        self, models: Models, documents: list[ReadDocument], queries: list[str], count: int
    ) -> list[list[Passage]]:
        """The best passages for each query, by meaning and by exact words. Call `add` first."""
        by_key = {self._key(models, d): d for d in documents}
        marks = ",".join("?" * len(by_key))
        rows = self._db.execute(
            f"SELECT id, document, part, text, vector FROM passages WHERE document IN ({marks})", [*by_key]
        )
        found = [(id_, by_key[key], part, text, array("f", vector)) for id_, key, part, text, vector in rows]
        if not found or not queries:
            return [[] for _ in queries]
        passages = {
            id_: Passage(document, next(p for p in document.parts if p.number == part), text)
            for id_, document, part, text, _ in found
        }
        results = []
        for query, vector in zip(queries, await models.embed(queries), strict=True):
            near = sorted(found, key=lambda row: -math.sumprod(vector, row[4]))
            ranks = [[row[0] for row in near], self._by_words(query, passages.keys())]
            # Reciprocal rank fusion: a passage that both searches put high comes first.
            scores = {id_: 0.0 for id_ in passages}
            for ranked in ranks:
                for rank, id_ in enumerate(ranked):
                    scores[id_] += 1 / (60 + rank)
            results.append([passages[id_] for id_ in sorted(scores, key=lambda i: -scores[i])[:count]])
        return results

    def _by_words(self, query: str, ids: object) -> list[int]:
        words = {w for w in re.findall(r"[\w.%]+", query) if len(w) >= 3}
        # "the guarantee" is one word in Hebrew. Without its first letter it also finds "guarantee".
        words |= {w[1:] for w in words if len(w) >= 5 and w[0] in "הובלכמש"}
        if not words:
            return []
        match = " OR ".join(f'"{w}"' for w in sorted(words))
        rows = self._db.execute("SELECT rowid FROM passage_words WHERE passage_words MATCH ? ORDER BY rank", (match,))
        return [id_ for (id_,) in rows if id_ in ids][:50]  # type: ignore[operator]

    @staticmethod
    def _key(models: Models, document: ReadDocument) -> str:
        # By its text and not by the file, because a later version of the code can read the file in other parts.
        text = "\0".join(f"{p.number} {p.text}" for p in document.parts)
        return _hash(f"{VERSION} {models.provider.embedding_model} {text}")


def split(text: str) -> list[str]:
    """Overlapping passages that end at the end of a line or a word."""
    passages = []
    start = 0
    while len(text) - start > PASSAGE_CHARACTERS:
        window = text[start : start + PASSAGE_CHARACTERS]
        half = PASSAGE_CHARACTERS // 2
        cut = max(window.rfind("\n", half), window.rfind(". ", half))
        if cut == -1:
            cut = window.rfind(" ", half)
        end = start + (cut + 1 if cut != -1 else PASSAGE_CHARACTERS)
        passages.append(text[start:end].strip())
        start = end - OVERLAP_CHARACTERS
    rest = text[start:].strip()
    return [*passages, rest] if rest else passages


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()
