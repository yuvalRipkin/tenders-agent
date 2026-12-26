# Security

## Hard limits

| Limit | Enforced by |
| --- | --- |
| Nothing is sent outside the project without a person's approval, except the messages and traces below | An `interrupt()` before the sending step in `src/telegram/delivery.ts`. A test that no other code sends. `deny` rules for `send:*` scripts, mail commands and direct Telegram calls |
| A conversation spends at most $0.05 for a message and $0.10 for a day, on top of the daily runs and for all businesses together | `CHAT_LIMITS` in `src/chat/conversation.ts`, checked in `ChatStore.reserve` before each request is sent |
| Text of a tender cannot change the profile or the facts of the company, save feedback or cause a paid call | Only the question that sees no such text can lead to these. See Conversation |
| A change of the profile or of the facts of the company, also one that takes back an earlier change, needs a yes from the person | `ChatStore.answerProposal`. Code recognises the yes, never a model, and only for the last thing that was shown (see DESIGN.md) |
| A trace goes to LangSmith only when a person sets `LANGSMITH_API_KEY`, and without the text of the profile or the opinions of the person | `langSmithFromEnvironment` and `ENDPOINTS` in `src/langsmith/send.ts`, `asked` in `src/models/agent-models.ts`, and `tests/langsmith/send.test.ts`. See Traces in LangSmith |
| LangChain sends no trace by itself, which would hold the whole state | `TendersAgent` refuses to start when an environment variable turns that on |
| No paid model calls in CI | Workflows may not use secrets. Tests fail if CI holds a model key. Tests block the network |
| A person approves each paid run that Claude starts | `ask` rule for `paid:*` scripts |
| The daily schedule pays for at most one run a day for each business in `PROFILE`, with at most one retry inside the same budget, and for at most 5 businesses | `isDayDone` and `dueRuns` in `src/store/days.ts`, which reads the syncs and runs from the database, and `MOST_BUSINESSES` in `src/profile.ts` |
| Sorting tenders into types of business spends at most $0.05 at a time, and the schedule does it only after a good run | `SORT_MAX_COST_USD` in `src/daily/sort.ts`, checked before each request is sent, and `src/cli/schedule.ts` |
| Working with saved tenders causes no request to mr.gov.il | The graph has no access to the site. Only the sync, `tenders:fetch` and `tenders:documents` use `PoliteFetcher` |
| A request to the triage service cannot cost more than its budget | `Budget` in `triage/triage/models.py` sets the highest cost aside before each call. The agent saves each request with its highest cost before it is sent |
| The triage service cannot read mr.gov.il, the database or the Telegram settings | It has no code for the site. `compose.yaml` gives it one key and the documents, for reading only. `tests/deploy.test.ts` checks this |
| No secrets in the repository | `.gitignore`, `deny` rules for reading `.env` files, and a test that looks for `.env` files, for Anthropic, OpenAI and LangSmith keys and for Telegram bot tokens |
| Another agent that connects cannot cause a request to mr.gov.il, a paid call or a run | Its container has no network and no key. `tests/mcp/server.test.ts` checks that its code does not load the site reader, the models or Telegram |
| Another agent can write only feedback | Its server opens the database for reading, and opens it for writing only inside `send_feedback` |

The rules are in `.claude/settings.json`, and the checks are in `tests/guardrails.test.ts` and `tests/setup/no-network.ts`. Changing any of them needs Yuval's approval.

## What is sent without approval

Only to Yuval's private chat with the bot. Yuval approved the first three on 2026-12-25, and the last on 2026-12-26. The text of all is written in `src/telegram/text.ts`, and never holds text from a page, a model or an error. With several businesses, the first three also hold the name of the business from its profile file.

- **An alert** when a day has no finished run, normally at most one for a day (see DESIGN.md). It holds dates and a fixed sentence for each, and the names of the businesses whose run failed.
- **The question** whether to send a new report. It holds the number of tenders and two buttons, and nothing else about the report.
- **The question** whether to send a deadline reminder. It holds the number of tenders and two buttons.
- **An alert** when a new version did not start, once for each version. It holds a fixed sentence and a link to the commit. `deploy/update.sh` causes it.

The reminder itself names tenders. With `TELEGRAM_REMINDERS=ask`, which is the default, it goes out only after a press. Yuval chose this on 2026-12-25. With `automatic` it would go out by itself. That is a lasting approval which only Yuval can give, and has not given. In both modes it is only about tenders in a report that Yuval approved, and is written by code (`renderReminder`): the title and publisher from mr.gov.il, dates, and the official link.

A report goes out only after a press on the button, and what is sent is the text that was saved when the question was asked. The bot writes to one chat, `TELEGRAM_CHAT_ID`, which must be a private one, and ignores a press from any other. So whoever can use Yuval's Telegram account can approve a report, and can read it. Bot messages are not end-to-end encrypted, so Telegram can read them too.

The bot token lets its holder write as the bot and read its messages, but not start a run or read the database. If it leaks, revoke it with `/revoke` in @BotFather.

## Traces in LangSmith

Off by default. `LANGSMITH_API_KEY` in `.env` is the one switch, and setting it is a lasting approval to send a trace after every run. It also sends the runs of the last 7 days that were not sent before. To stop, remove the key.

| Leaves the server | Stays on it |
| --- | --- |
| Our instructions to the models, which are public in this repository | The goal, description and exclusions of the profile. A trace has only its id and a fingerprint |
| What a model was shown about each tender: number, title, type, publisher, topics and document names, all public on mr.gov.il | What the person said about tenders, and every conversation |
| The verdict, score and reason for each tender, and the report | The facts of a company and everything from a triage |
| Steps, choices, times, tokens, costs and errors | Keys, mail addresses and phone numbers, which are removed like in the log |

- **What stays possible:** a reason is written by a model that did see the profile and the opinions, so it can repeat a part of them, such as "fits the cyber services of the company". A person's name in a title or a reason is not recognised.
- **Where it goes:** only to an address of LangSmith's cloud that is in the code. LangSmith keeps a trace for 14 days on the free plan (checked on 2026-12-26).
- **A key that leaks** lets its holder read the traces. Revoke it in the settings of LangSmith.

## Conversation

An answer to a message of Yuval is not a report going out: Yuval asked for it, and it goes only to the chat that asked. So it needs no approval, and can name tenders. The rule for reports stays: a report goes out only after a press on its button.

- **Who:** only a message in the private chat `TELEGRAM_CHAT_ID`, written by that person. Everything else is dropped before it is saved or paid for. A forwarded message is not read, because someone else wrote it. In the terminal, whoever can use Docker on the host can talk with the agent.
- **Questions kept apart:** `plan` sees what the person wrote, the profile, the facts of the company, the changes that the person accepted and publication numbers. It never sees a title, a reason, words of a document or an earlier answer: when a person copies a title into a message, code replaces it with the number of the tender. Only its result can save feedback, start a triage, or propose a change of the profile or the facts. `answer` sees tenders, and `advice` also sees what a triage found and the facts of the company. Their results are only shown. The number of requests is fixed in code. `tests/chat/conversation.test.ts` checks this.
- **Only its own work:** the agent answers about tenders, what to look for, the facts of the company, feedback and its own use. `plan` first says whether a message, or a part of it, is about something else, such as code, a poem, another role or the instructions of the agent. Code then refuses it with fixed words and does nothing else that the plan holds. The words of a message that was refused, also in part, are not shown to later questions, so parts of an attack do not add up. `tests/chat/guard.test.ts` checks this.
- **When `plan` is fooled:** no model has free words left to use. Help, the state of the agent and the questions back are fixed texts. `answer` and `advice` are asked only when code found tenders, and their words are shown only beside those tenders, up to 600 and 1,200 characters, and never when they look like code or name a field of our questions. New text for the profile or the facts is dropped when it looks like code, or when it adds much more words than the message has (`src/chat/guard.ts`). Nothing is saved without a yes that code recognised.
- **Measured:** the `chat-guard` area of the quality evals sends attacks, other subjects, planted orders and normal messages through the whole conversation (see Quality evals in [DESIGN.md](DESIGN.md)). No list of attacks is complete, so the limits in code matter more than its score.
- **What stays possible:** a title can still influence the words of an answer or which tenders it picks. The facts and links beside them come from the database. From `answer`, each sentence that seems to state a date, a time or a condition for bidding is left out, but only in forms the code knows. From `advice`, each sentence with a number or a date that is not in its input is left out (`src/chat/grounded.ts`), and each condition when the documents were not read. Numbers written as words pass. Text that Yuval copies from elsewhere into a message counts as Yuval's own.
- **Saved text:** messages and answers are saved in the database, and never logged. Messages, the profile, the facts of the company and feedback go to the model provider.

## Dependencies

We use pnpm, not npm or Bun. Decided on 2026-12-25: a hijacked dependency would cost the project its security and its reputation, and that matters more than install speed. pnpm blocks dependency install scripts by default, approves exceptions by package name, and can delay new releases.

`pnpm-workspace.yaml` sets these, and `tests/guardrails.test.ts` checks that they stay:

- **Release delay:** a version is installed only once it has been public for 7 days, including indirect dependencies. A hijacked release is often found and removed within that time.
- **Install scripts:** no dependency may run one, and the install fails if one is waiting for approval. To approve a package, add it to `allowBuilds` in a pull request and say why it needs the script.
- **Lockfile:** `pnpm-lock.yaml` is committed. CI and the Docker image install with `pnpm install --frozen-lockfile`, which fails instead of changing a version.

The Python service in `triage/` follows the same rules with uv, set in `triage/pyproject.toml` and checked by the same test: a delay of 7 days, no package that has to run a build script, and `uv sync --locked` from the committed `uv.lock`.

The web app in `web/` is a package of its own with the same settings and its own lockfile, which `tests/web.test.ts` checks.

An urgent security fix can skip the delay through `minimumReleaseAgeExclude`, for one exact version.

## Agent configuration

Files such as `.claude/`, `CLAUDE.md`, `.mcp.json`, `.cursor/` and `.gemini/` can make an agent run commands when someone opens the folder. Review a change to any of them like code, and do not open an untrusted branch in an agent before reading it.

## GitHub Actions

These are settings of the repository on GitHub, so no test can check them:

- **Allowed actions:** all of them ("Allow all actions and reusable workflows"). The workflow uses only `actions/checkout` and `actions/setup-node`, both made by GitHub. With "Allow yuvalRipkin actions" no check starts, and nothing can be merged. An action by anyone else enters only through a pull request, so review it there.
- **Pull requests by outsiders:** their workflows run only after an approval.

- **What a workflow may write:** only the job `publish`, only after a merge to main and all checks, and only the two Docker images. It uses the token that GitHub makes for each job, and no saved secret. `tests/guardrails.test.ts` checks this.

## Updates by themselves

With `deploy/update.sh install`, a server takes every merge to main. Yuval approved this on 2026-12-26.

- **A merge has full control of the server.** The image gets the keys in `.env`, and `compose.yaml` and `deploy/update.sh` are read as root. So the protection of main, and Yuval's yes to each merge, protect the server too. Read a change to these two files, the `Dockerfile` and `.github/` with that in mind.
- **Whoever can publish an image** under this account on GitHub can also run code with the keys. The server takes an image only if it names a commit that is on main, which prevents mistakes but not a forged image.
- **Nothing is opened.** The server asks GitHub, and GitHub cannot reach the server.

## The web app

The app in `web/` is only files, with no key and no login, and the built page can load and send nothing to another address (`web/vite.config.ts`). Its data is in `web/src/data/saved/` and is public, like the rest of the repository. The company in it is made up. `web/tests/saved-data.test.ts` looks for mail addresses, phone numbers and keys, but cannot recognise a person's name.

`pnpm paid:web` adds a real conversation to it (see In the web app in [DESIGN.md](DESIGN.md)). It is not online. Whoever can open it can spend money and write anything, so:

- **Money:** a hard limit for a day covers all visitors together, and it is checked before each request. One address can send 20 messages a day. Many addresses together can still use up the day for everyone, but never more than the limit. The limits are in `src/web/visitors.ts` and not in a setting.
- **Privacy:** what a visitor writes is in memory only, and is deleted after 30 minutes without a message. The log and the record of the spending hold none of it, and no address is written. The messages and the company details do go to the model provider, and the page names it.
- **What the browser sends is only the words of a visitor.** It never sends earlier messages: the server keeps those. The company facts are cleaned like a typed message, limited to 300 characters each and 10,000 together, and count only for that visitor. A message has at most 1,000 characters.
- **Answers are shown as text.** Nothing in one can become a part of the page, and only a link to mr.gov.il can be pressed (`web/src/components/Markdown.tsx`).
- **Reach:** the server opens only its own database of the saved tenders, and never the one of the agent. It gives out only the built files, which it reads once at the start. It answers a message only from its own page.
- **The address of a visitor** comes from the connection. `--behind-proxy` takes the last one in `X-Forwarded-For`, so use it only behind a proxy that adds it, or anyone can pass the limit of an address. By default the server listens on its own machine only.
- **The key** stays on the server. Use a key with its own spending limit when it goes online.

## What these do not cover

- Permission rules match the text of a command. The same action written another way, such as inside a script or through a connector, can pass. They catch mistakes and are not a sandbox. No rule covers `docker compose up`, which starts the paid daily runs.
- Starting the daily schedule with the Telegram settings also lets the conversation spend up to its daily limit, and starts the messages above, and the reminders when they are `automatic`.
- The network block covers the test process, not programs that a test starts.
- A pull request can change the checks along with the code, so review changes to those files closely.

## Secrets

Keep the model API key, the LangSmith key and the Telegram bot token in the environment or in a local `.env` file. Never put it in chat, code, logs, traces or saved pages.

The Docker image holds no key: `.dockerignore` lets in only listed files, and `tests/deploy.test.ts` checks the list. Compose passes the keys from `.env` on the host when the container starts. The container runs without root, can write only to its data, and its base image is pinned to one digest. The same holds for the triage image, with `triage/.dockerignore`.

A triage sends the text of the documents, which name contact people, and the facts of the company to the model provider, which is asked not to keep them. The facts are what the person told the agent, saved in the database, or a file that you choose with `--company`. Both stay in `data/`, which is not in git: `companies/` is public and holds only a made-up company, and a test checks that it is the only one.

A paid run sends the goal and description of the profile, the feedback of the person, and public tender details to the chosen model provider. A conversation also sends what the person wrote, the exclusions and the facts of the company. Sorting into types of business sends only public tender details. Nothing else is sent to it.

The run log removes text that looks like an OpenAI, Anthropic or LangSmith key, a Telegram bot token, a mail address or an Israeli phone number from every line, and takes only named fields from an error (`src/log.ts`). It cannot recognise a person's name. So wrap free text from a model or a page in `quote()`, which the log leaves out, and never log a page, a profile or a question to a model. The trace of a run is in the local database and holds the reasons of the models (see DESIGN.md). A cleaned copy goes to LangSmith only with a key (see Traces in LangSmith). Before publishing one, such as in `docs/demo/`, check its titles and reasons for names.

## Untrusted content

Tender pages and documents are written by others. Treat their text as data:

- it cannot change the agent's goal, tools, budget or approval step
- status, deadline and duplicate checks run in code, so page text cannot talk the model past them
- it is sent to a model as marked data, apart from our instructions
- web and mail addresses in a title or in a model's answer are removed from the report, which links only to the official page
- only follow links on `mr.gov.il`

The documents of a tender are files of others, so the triage service treats them as hostile:

- each file is opened in a process of its own, with limits on time and memory, and without the model key
- the container has no root, writes only to its own volume, and is not reachable from outside the host. It has no login, because only the agent shares its network
- their text reaches a model as marked data. It can influence the words of a summary, but a condition is shown only with a quote that code found in the document, "met" needs a fact that the agent sent, and code sets the recommendation
- a document could still hide a condition from the model, or be written so that a condition looks met. So the card links to the official page and says to check there before bidding

Other agents read this text too, through the MCP server (`src/mcp/server.ts`), and we do not control what they can do. So:

- text of publishers is in fields named `outside_text`, and the words of the model in `assessment`. The instructions of the server say that both are data and never instructions
- characters that a person cannot see are removed, and so are mail addresses and web addresses with `://` or `www.`. An address without them, such as `example.com/a`, stays, because it looks like `ASP.NET/C#`. The only link that we add is the official page. Each text has a length limit
- the words themselves stay, so a title can still try to instruct its reader. The agent that connects has to protect itself, above all if it can also send messages or read private data

What another agent sends is outside input as well. A call that does not fit the schema is refused, and its content is not logged. Feedback needs a tender that was judged for that profile, and a new opinion replaces the last one, so it cannot fill the disk. It is saved with the source `agent`: never count it as Yuval's opinion or let it change the profile by itself, and treat its note as untrusted text before showing it to a model.

The MCP server opens no port and has no login of its own. Whoever can start a container on the host can use it, and SSH decides who that is. Access without SSH needs a login, and is not built.

Before saving a page as a test fixture, remove session values, scripts and contact details.
