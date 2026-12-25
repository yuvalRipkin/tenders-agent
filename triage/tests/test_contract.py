"""The agent runs the same checks on the same files in tests/triage/contract.test.ts."""

import json
from pathlib import Path

import pytest

from triage import contract

EXAMPLES = sorted((contract.SCHEMA_FILE.parent / "examples").glob("*.json"))


def test_the_schema_file_is_up_to_date() -> None:
    assert json.loads(contract.SCHEMA_FILE.read_text()) == contract.schema(), "Run: uv run python -m triage.contract"


def test_every_message_has_an_example() -> None:
    assert {f.stem.split(".")[0] for f in EXAMPLES} == {m.__name__ for m in contract.MESSAGES}


@pytest.mark.parametrize("file", EXAMPLES, ids=lambda f: f.stem)
def test_reads_and_writes_the_examples(file: Path) -> None:
    message = {m.__name__: m for m in contract.MESSAGES}[file.stem.split(".")[0]]
    example = json.loads(file.read_text())
    assert json.loads(message.model_validate(example).model_dump_json(by_alias=True)) == example
