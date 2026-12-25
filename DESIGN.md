# Design

Status: the reader for mr.gov.il (`src/source/`), the database (`src/store/`), the graph (`src/graph/`), the model calls (`src/models/`) and the checks listed in [SECURITY.md](SECURITY.md) are built. On 2026-12-25 the OpenAI models judged the saved pages for both profiles (`paid:sample`). No full run on live tenders was made yet.

## Graph

```mermaid
flowchart LR
  plan_search --> fetch --> filter --> next{next step}
  next -->|tenders not judged yet| evaluate --> next
  next -->|searches left after a resume| fetch
  next -->|unclear tender| investigate --> next
  next -->|too few matches| refine_search --> fetch
  next -->|enough, or budget used, or source failed| compose_report --> persist
```

`chooseNext` in `src/graph/graph.ts` makes the choice in code, from the state. Narrowing a search that finds too much is not built yet.

| Node | Job | Uses a model |
| --- | --- | --- |
| `plan_search` | Turn the goal and profile into search queries | Yes, the stronger one |
| `fetch` | Read tenders from the source and normalise their fields | No |
| `filter` | Keep open tenders with a valid deadline, apply exclusions, drop duplicates | No |
| `evaluate` | Return a structured fit score, reason and confidence | Yes, the cheap one |
| `investigate` | Read the details of an unclear tender before deciding | Yes, the stronger one |
| `refine_search` | Widen or narrow the queries | Yes, the stronger one |
| `compose_report` | Build the report, with a source link for each tender | No, so that no date or link can be made up |
| `persist` | Save tenders, decisions and run metrics | No |

State is explicit and typed (`src/graph/state.ts`): profile, queries, candidates, decisions, cost so far and step count.

- **Budget:** the limits are saved with the run, and a resumed run keeps them. When a run reaches its step or cost budget it stops looking, reports what it has, and saves it. The budget is checked between steps, so the last paid step can go over it.
- **Small steps:** `fetch` takes one query, `evaluate` 10 tenders and `investigate` one tender. Each step is saved before the next one starts, so a failed run resumes without repeating finished steps. Deadlines and earlier decisions are checked again after a resume.
- **Source failure:** when mr.gov.il refuses, stops answering or closes for the day after tenders were read, the run stops asking and reports what it has, including the pages of a search that was cut short. The reason is saved with the run. Unclear tenders wait for the next run. A tender whose page failed is read after the others from then on, so one bad page cannot block them. Pages that failed take turns.
- **Model answers are checked:** an invalid answer, or one about a tender that was not asked about, is recorded as a problem. That tender stays undecided and is judged again in the next run. The same holds for a refusal or an answer that was cut short, and its cost still counts.

Tools: `search_tenders`, `get_tender_details`, `check_history`, `save_match`, `get_profile`. `fetch_tender_document` is added only for the threshold-condition stretch goal.

## Models

The graph asks its questions through `AgentModels`. `src/models/agent-models.ts` holds the prompts, for any provider, and `src/models/provider.ts` holds the models and their prices. `MODEL_PROVIDER` is the one setting that changes the provider:

| `MODEL_PROVIDER` | Key | Cheap | Stronger |
| --- | --- | --- | --- |
| `openai` (when not set) | `OPENAI_API_KEY` | `gpt-6-luna` | `gpt-6.1-terra` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-5-5` | `claude-sonnet-5-6` |

- **Cost** is computed from the tokens each answer reports and the price table. When a model is changed, change its prices with it, or the budget is wrong. The output of one answer can cost at most $0.04 on any model, so a more expensive model gets a shorter limit. An answer that reaches the limit is paid for but not used.
- **`evaluate` sees** the title, type, publisher and publication number. **`investigate` also sees** the topics and the names of the documents, not their content. Status and deadline stay in code.
- **Failed requests:** the agent asks again only when the provider refused to take the request (too many requests, or overloaded), which costs nothing. After any other failure, such as a timeout, the attempt may be billed without being counted, so the run stops and a person continues it with `--resume`. Each such failure can leave one request uncounted.
- **Reasons are the model's assessment**, and the report says so. When a reason seems to state a threshold condition, such as experience or a guarantee, `src/models/conditions.ts` withholds it and the tender becomes unclear, because the model never saw the documents. The check looks for known words, so it can miss a condition worded another way.
- **`exclusions` are not sent**, because code applies them.

Three commands call a model. All cost money, so a person approves each one:

- `pnpm paid:sample --profile <file>` judges the saved test pages in two calls, with one made-up title that asks for a match. It does not contact mr.gov.il, so it can check a key or a prompt at any hour.
- `pnpm paid:run --profile <file>` is a full run on live tenders, inside the visiting hours. `--resume <run id>` continues one that failed or was killed, and `--max-cost <dollars>` sets the budget of a new run, or `MAX_COST_USD` does. Without either it is $0.04, the only default (`DEFAULT_LIMITS`).
- `pnpm paid:schedule` starts a full run every day until it is stopped, so starting it approves them all. It is what the Docker image runs.

Behind an HTTPS proxy, such as in a Claude Code cloud session, Node.js uses the proxy only when `NODE_USE_ENV_PROXY=1` is set.

## Profile

A profile is a JSON file in `profiles/`, and nothing about a business is written in code. To serve another business, add a file or edit one.

- `goal` and `description` are free text. Only a model reads them, to choose the searches and to judge each tender. So what is irrelevant in free text has no effect before a model runs.
- `exclusions` are exact words or phrases. Code removes a tender whose title contains one, before any model.
- `id` ties the memory to the profile (see Storage).

`pnpm tenders:fetch --profile <file>` shows what the filter keeps for a profile, without a model.

## Storage

SQLite holds `tenders`, `matches`, `feedback` and `runs`. The publication number (`מס' פרסום`) identifies a tender across runs. LangGraph's checkpointer stores graph state in a separate file, under the run id. The state of a completed run is deleted after 7 days. A failed run keeps its state, so that it can be resumed.

- `matches` holds one decision per tender and profile id: rejections, and tenders that a report showed. A tender that was reported never reaches the model again for that profile. A rejected one does when `goal` or `description` changes. For a different business use a new id, which starts with an empty memory.
- Each decision keeps the status and deadline it was based on, so that a later change can be noticed. Reporting such changes is not built yet: until then, a changed tender that was already decided stays filtered out.
- Decisions, tenders and run metrics are saved in one transaction at the end of a run. A run that fails before that marks nothing as seen.
- One run at a time works with a database. A second one fails at once, because two overlapping runs could report the same tender. The lock is a file next to the database, and the system releases it when a process crashes.
- To change a table, add a migration in `src/store/database.ts`. Never edit one that was merged.

The checkpointer package asks for `better-sqlite3` 12, which needs an install script. An override in `pnpm-workspace.yaml` uses version 13, which does not. Remove it when the package accepts 13.

## Daily runs

`src/cli/schedule.ts` waits for the planned time and starts `run-agent.ts` as a separate process, so a crash in a run does not stop the schedule. It lives in the image, not in the host's cron, so every host runs the same thing. [DEPLOY.md](DEPLOY.md) has the steps.

- The time is in UTC, like the visiting hours of the site, so it fits in winter and summer time.
- At most one automatic run a day. Any run that day counts, also a failed one or one that a person started, so a restart never pays twice. `tests/schedule.test.ts` plays the loop on a fake clock.
- When the host was off at the planned time, the run starts once it is back and online, if the site stays open for 30 more minutes.
- A run that could not begin, for example because a person was resuming another one, cost nothing and is tried again after 10 minutes.
- All state is in `/app/data`, on a volume: the database, the checkpoints, and the fetcher's lock and last request time.

## Run log

A run writes a log with `pino` (`src/log.ts`): one JSON object per line, on stderr. The report goes to stdout, so `pnpm --silent paid:run --profile <file> 2>>run.log` keeps them apart.

- Every line of a run has `time`, `level`, `runId` and `msg`. The daily schedule writes to the same log, without a `runId`. A line about a step also has `step`, the name of the node.
- A step writes `step started`, and then `step finished` with its duration (`ms`) and `costUsd`, or `step failed` with the error. **When a run hangs or is killed, its last line is the step it was in.**
- A problem that did not stop the run is a `warn` line. An answer of a model appears in it as `«…»`; the saved state of the run keeps the text. `run finished` has the totals, and `run failed` the error.
- A log that cannot be written, for example on a full disk, does not stop the run.
- The cost of a step that failed is not known, so its line has none (see Models).
- A command that cannot begin, for example because a key is missing or the site is closed, prints a plain error instead. Node.js can add plain lines of its own, such as its warning about SQLite.

The log is not a full trace. It does not show single model requests, page requests, or why a tender was decided.

## Approval before sending

Sending goes through LangGraph's `interrupt()`. The graph stops, its state is saved, and it continues only when a person approves.

`tests/graph/run.test.ts` checks that a run paused by `interrupt()` can be resumed through a new checkpointer on the same SQLite file, and that the approved step runs once. The node that calls `interrupt()` starts again from its first line, so keep the sending in a separate node after it.

## Source: mr.gov.il

The data.gov.il procurement dataset was rejected for discovery. On 2026-12-25 its newest record was from 2021-02-08.

### What the site allows

Checked on 2026-12-25.

- **robots.txt:** `https://mr.gov.il/robots.txt` redirects to the home page. The file is served at `https://mr.gov.il/ilgstorefront/robots.txt`, which is not where crawlers look by default. We follow it anyway.
- **Terms of use:** none found. The home, about, sitemap and registration pages link to no terms, and a web search found none for this site. That is not permission, so check again if the site adds them.
- **Bot protection:** the pages load a script and set cookies that look like a bot-detection service. Plain requests from a cloud server were served normally.

| robots.txt rule | What we do |
| --- | --- |
| `Crawl-delay: 10` and `Request-rate: 1/10` | At most one request every 10 seconds, never in parallel |
| `Visit-time: 0400-0845` (UTC) | Fetch only in that window: 06:00 to 10:45 in Israel in winter, 07:00 to 11:45 in summer |
| `Disallow` on `cart`, `checkout` and `my-account` | Never request them |

`PoliteFetcher` enforces this table, and it is the only code that may request a page from the site. It saves the time of the last request, and holds a lock from the wait until the answer. So the 10 seconds and the one request at a time also hold between processes that share the `data/` folder. Copies on different machines do not share it, so run the reader in one place only.

We also:

- identify the client in the User-Agent as an automated reader, and never imitate a browser. It names no person or project
- stop the run on a challenge page, a redirect or any error except a 404, and never try to get around it
- reuse a tender's details for 12 hours instead of asking again (after changing a parser, delete `data/mr-gov-il/pages/`), and fetch a detail page only for a tender that passed `filter`
- leave out the names of contact people, which detail pages show: only parsed fields are stored, never the page, and `scripts/clean-page.ts` removes them from test pages

### Volume

The tender search listed 9,096 non-archived results at 20 per page, so a full pass is about 455 requests, or 76 minutes. The window fits about 1,700 requests. Results are sorted by update date, so a daily run should need only the first few pages. The statuses that can still accept bids (`חדש`, `פורסם`, `עודכן`, `בעדכון`) had 440 results on 2026-12-25, or 22 pages.

### Fields

The pages are rendered on the server, so no browser is needed.

- Search results: title, publisher, publication number, status, procedure number, publication date, update date, submission deadline
- Detail pages add: submission start, topics, and a dated list of documents

Dates are `DD/MM/YYYY`, and deadlines include a time. The pages state no time zone, so we assume `Asia/Jerusalem`, and store deadlines as UTC instants. A deadline that is present but unreadable is reported as a problem, never dropped silently. A status we do not know becomes `unknown`, never `open`.

### Not checked on the live site yet

These follow the conventions of the shop software behind the site (SAP Commerce), and need one run inside the visiting hours:

- `page=1` asks for the second page of results. If the site ignores it, the search fails with an error instead of returning the first page twice
- several `status` filters in one query mean "any of these". The reader also checks each status itself
- free text goes at the start of `q`
- how a page with one result or none words its count. The reader only knows `נמצאו N תוצאות`
- whether a tender without a deadline shows an empty deadline field or no field. The second is reported as a problem

## Testing

`tests/graph/run.test.ts` runs the whole graph on made-up tenders with a fake model, including a second run that must report nothing. End-to-end tests on saved pages will do the same.
