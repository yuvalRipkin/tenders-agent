# tenders-agent

An agent that finds Israeli government tenders on mr.gov.il, judges how well each one fits a business profile, and writes a short report. Node.js, TypeScript and LangGraph.js, with a Python service in `triage/` that reads tender documents.

- [PRODUCT.md](PRODUCT.md): who it is for, what is in scope, and how success is measured
- [DESIGN.md](DESIGN.md): the graph, the state, and the rules for reading mr.gov.il
- [SECURITY.md](SECURITY.md): hard limits and what enforces each one
- [DEPLOY.md](DEPLOY.md): how to run it every day with Docker, on any host
- [web/README.md](web/README.md): the web app, which is a public demo with saved data

Read the one your change touches, and update it in the same pull request when the change makes it wrong.

## Commands

- `pnpm install --frozen-lockfile`: install exactly what the lockfile lists. CI and the server use this command too.
- `pnpm verify`: lint, typecheck and tests. Run it before every pull request (the `verify` skill explains how).
- `pnpm tenders:fetch`: read open tenders from mr.gov.il and print JSON (`--text`, `--pages`, `--all`, `--detail <number>`, `--profile <file>` to apply its filter). It works only from 04:00 to 08:45 UTC. Behind an HTTP proxy, set `NODE_USE_ENV_PROXY=1`.
- `pnpm tenders:documents <number>`: download the documents of a tender from mr.gov.il to `data/documents/` (`--name <words>` for some of them). The same hours and proxy setting.
- `pnpm triage:verify`: the same checks for the Python service, with uv. Run it when `triage/` changed.
- `pnpm web:verify`: the same checks and a build for the web app, which is a package of its own. Run it when `web/` changed.
- `pnpm paid:web`: the web app with a real conversation, on http://127.0.0.1:8030 (`--port`). Without it, the app is only files and shows saved answers.
- `pnpm paid:card <number>`, `pnpm paid:dates <number>` and `pnpm paid:ask <number> "<question>"`: the triage of a tender from its downloaded documents. They need `pnpm paid:triage-service` in another terminal. The card uses the company facts told in the conversation, or the file given with `--company`.
- `pnpm paid:sort`: sort the open tenders that have no type of business yet (see Types of business in DESIGN.md).
- `pnpm evals:check`: the last result of the quality evals against their targets, for free. `pnpm paid:evals <area>` measures an area again (see Quality evals in DESIGN.md).
- Name a script that calls a paid model `paid:<name>`, and a script that sends anything outside the project `send:<name>`. The permission rules match on those prefixes.

## Rules

- Review any change to `.claude/` or `CLAUDE.md` in a pull request like code. These files tell an agent what to do and can run commands when the folder is opened.
- Use pnpm, not npm, Yarn or Bun, and uv for Python. Do not lower the release delay or allow an install script without Yuval's approval (see SECURITY.md).
- One branch and one pull request per piece of work. Run `/code-review` before opening it.
- The messages between the agent and the service are in `triage/contract/`. Change both sides and the examples together.
- A merge to main goes to the server by itself (see DEPLOY.md), and there is no staging. So before asking Yuval to merge, try the change in the cloud session: build the image, and run it on a copy of saved data with a pretend Telegram. When it can change answers, also use a real model, within the spending that Yuval approved. Say in the pull request what was tried and what was not.
- This repository is public. Real facts of a company stay in `data/`, never in `companies/`.
- Everything in the product is available to the agent. A new page, command or tool is finished only when the conversation can use it: add it to `src/chat/abilities.ts` and to the tables in `tests/chat/abilities.test.ts` and `web/tests/abilities.test.ts`, which fail without it.
- Facts that decide whether a tender is shown (open status, deadline, duplicates) are checked in code, never by the model.
- Every claim in a report links to its official page. Never state a threshold condition that was not read from a source.
- Request pages from mr.gov.il only through `PoliteFetcher`, which keeps the limits of its robots.txt. Never use curl or a browser for it.
- Tests use saved pages and fake models. The network is blocked in tests.
- Check LangGraph features in the JavaScript docs. The Python docs describe a different API.
- A pull request that changes a prompt, a model or a profile includes a new accuracy result. For the first look at a tender (`evaluate`), run `pnpm paid:evaluate`, commit `evals/<profile>/result.json`, and put the old and new numbers in the pull request. A free test fails without it. For anything else that asks a model, run `pnpm paid:evals <area>` for its area, commit `eval-results/`, and put the old and new numbers in the pull request, or say that it was not measured (see Quality evals in DESIGN.md).
