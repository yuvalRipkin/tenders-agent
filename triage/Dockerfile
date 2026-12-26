# The triage service. compose.yaml starts it. It holds no key and no data.

# Pinned to exact images. To update: `docker pull`, then copy the new digest here.
FROM astral/uv:0.11.32@sha256:df4cae8f3a96d175e2e5f992e597550000edbe78fdc2594d5cd8de1a217f504c AS uv
FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS base
WORKDIR /app

FROM base AS dependencies
COPY --from=uv /uv /bin/uv
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-python-downloads

FROM base
ENV PYTHONDONTWRITEBYTECODE=1 DOCUMENTS_FOLDER=/documents LIBRARY_FILE=/library/library.sqlite
COPY --from=dependencies /app/.venv ./.venv
COPY --chmod=a+rX triage ./triage
# A new volume takes its owner from these folders. The agent has the same user id, and writes the documents.
RUN useradd --uid 1000 triage && mkdir /library /documents && chown triage /library /documents
USER triage
EXPOSE 8020
CMD [".venv/bin/python", "-m", "uvicorn", "--factory", "triage.server:main", "--host", "0.0.0.0", "--port", "8020"]
