"""The service. It has one address for each tool, and does one request at a time.

It has no login: only the agent's container can reach it, and compose.yaml publishes no port.
"""

import asyncio
import os
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import JSONResponse

from triage.card import make_card
from triage.contract import (
    Answer,
    Card,
    CardRequest,
    DatesAndPapers,
    DatesAndPapersRequest,
    Failure,
    QuestionRequest,
)
from triage.dates_and_papers import list_dates_and_papers
from triage.library import Library
from triage.models import Budget, BudgetReachedError, Models, OpenAIProvider, Provider, ProviderError
from triage.question import answer_question

# Shorter than the agent waits (src/triage/client.ts), so that it always hears what was spent.
MAX_SECONDS = 280

type AnyRequest = CardRequest | QuestionRequest | DatesAndPapersRequest
type Tool[Q, A] = Callable[[Q, Models, Library, Path], Awaitable[A]]


def create_app(folder: Path, library_file: Path | str, connect: Callable[[], Provider]) -> FastAPI:
    @asynccontextmanager
    async def life(app: FastAPI) -> AsyncIterator[None]:
        # Here and not at the first request, so that a missing key stops the service at once.
        app.state.provider = connect()
        app.state.library = Library(library_file)
        yield
        app.state.library.close()

    app = FastAPI(title="Tender triage", lifespan=life, docs_url=None, redoc_url=None, openapi_url=None)
    turn = asyncio.Lock()

    async def run[Q: AnyRequest, A](tool: Tool[Q, A], request: Q) -> A | JSONResponse:
        budget = Budget(request.max_cost_usd)
        try:
            async with asyncio.timeout(MAX_SECONDS), turn:
                return await tool(request, Models(app.state.provider, budget), app.state.library, folder)
        except BudgetReachedError:
            status, error = 402, "the budget is too small for this request"
        except ProviderError as failure:
            status, error = 502, f"the model provider failed: {failure}"
        except TimeoutError:
            status, error = 504, f"it took more than {MAX_SECONDS} seconds"
        failed = Failure(error=error, cost_usd=budget.spent_usd)
        return JSONResponse(failed.model_dump(by_alias=True), status)

    @app.get("/health")
    async def health() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/card", response_model=Card)
    async def card(request: CardRequest) -> Card | JSONResponse:
        return await run(make_card, request)

    @app.post("/question", response_model=Answer)
    async def question(request: QuestionRequest) -> Answer | JSONResponse:
        return await run(answer_question, request)

    @app.post("/dates-and-papers", response_model=DatesAndPapers)
    async def dates_and_papers(request: DatesAndPapersRequest) -> DatesAndPapers | JSONResponse:
        return await run(list_dates_and_papers, request)

    return app


def main() -> FastAPI:
    """For `uvicorn --factory triage.server:main`."""
    return create_app(
        folder=Path(os.environ.get("DOCUMENTS_FOLDER", "../data/documents")),
        library_file=Path(os.environ.get("LIBRARY_FILE", "../data/triage-library.sqlite")),
        connect=OpenAIProvider,
    )
