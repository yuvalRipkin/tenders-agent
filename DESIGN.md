# Design

Status: the reader for mr.gov.il (`src/source/`), the daily work (`src/daily/`), the database (`src/store/`), the graph (`src/graph/`), the model calls (`src/models/`), the connection for other agents (`src/mcp/`), the conversation (`src/chat/`) and the checks listed in [SECURITY.md](SECURITY.md) are built. On 2026-12-25 the OpenAI models judged the saved pages for both profiles (`paid:sample`). The full agent also ran on real tenders from another agent's export ([README.md](README.md) shows it). The first sync of the live site was made on 2026-12-26.

## Structure of the code

A file in `src/` imports only from its own folder and from the rows below its own, also for types. `tests/architecture.test.ts` fails when one does not.

| Folder | What it holds |
| --- | --- |
| `cli/` | One file for each command, and their settings. Everything is put together here |
| `telegram/`, `web/` | Sending to Telegram and reading from it, and the server that lets visitors of the web app talk with the agent. Neither imports the other |
| `daily/`, `chat/`, `mcp/`, `eval/`, `triage/`, `langsmith/` | The sync, sorting into types of business, schedule, day checks and reminders, the conversation, the connection for other agents, the accuracy evaluation and the quality evals, the triage of a tender (see Triage), and the copy of a trace for LangSmith. None of them imports another |
| `graph/` | The graph, its state, the report and the trace |
| `models/` | Prompts, providers, prices, the cost limit, and how code applies what a model answers about the facts of a company |
| `source/`, `store/` | Reading mr.gov.il, and the database. Neither knows the other |
| `tender/` | What a tender is, which ones can be bid on, the types of business, and what a judgment and a card of one hold |
| `log.ts`, `text.ts`, `israel-time.ts`, `profile.ts`, `company.ts` | Used everywhere. The last two are what is known about the business: what to look for, and the facts that a triage checks conditions against |

`Store` (`src/store/store.ts`) has one part for each subject, such as `store.tenders` and `store.runs`, each in its own file. A new subject gets a new file.

The top folder `triage/` is a Python service of its own, with its own packages, image and tests. Nothing in `src/` is Python.

The top folder `web/` is the web app, also a package of its own. It shows saved data, and never the database of the running agent. With `src/web/` behind it, its visitors can also talk with the agent (see In the web app). [web/README.md](web/README.md) says what in it is real, and how to connect it to other data.

## Two parts: collecting and working

```mermaid
flowchart LR
  site[mr.gov.il] -->|sync, in the morning| db[(database)]
  db --> agent[agent, at any hour] --> report
  db <-->|at any hour| chat[questions, feedback, profile, company facts]
  db -->|MCP server, at any hour| others[other agents]
```

The site allows visits only in the morning. So the sync copies every open tender into the database, and everything else reads only the database. A run of the agent never asks the site. A tender that is published at noon is seen the next morning, and every result says when the site was last read.

## Daily sync

`syncTenders` calls no model. Each day it:

1. reads the whole list of open tenders, 22 pages or about 4 minutes on 2026-12-25
2. compares each tender with the saved one, and saves what changed
3. marks a tender that left the list as no longer open
4. reads the pages of new and changed tenders only, one request each

The first sync also reads the page of every tender that can still be bid on. On 2026-12-26 that was 167 of the 440 tenders on the list, and the whole sync took 31 minutes. The other 273 are marked as open, but their deadline has passed (258) or is missing (15), so code removes them and their pages are not read. A page is saved as soon as it is read, so a sync that was cut short continues the next day.

- **Why the whole list:** results are sorted by update date, so reading only the top would find new tenders too. But a cancelled tender just disappears from the open list, and only the whole list shows that.
- **When a page is read again:** when any field of the list changed. The list shows an update date for each tender, without a time. So a page that was read on its update date is read once more on a later day, because more can change on the same day.
- **When a tender is taken off:** only when the list was read to its end, and did not move meanwhile. Otherwise nothing is taken off that day. A tender whose result could not be read stays as it is. Its status becomes `unknown`, because the list does not say why it left. It opens again if it returns.
- **Page against list:** a page is newer than the list, so its status and dates count until the list shows a change. What a page does not show stays as listed.
- **Pages that fail** are read after the others from then on, and take turns, so one bad page cannot block them. A tender that cannot be bid on any more gets no request.
- **Is the list enough?** The saved pages suggest it: the update date of tender 4000620575 (2026-12-01) is later than its newest document (2026-08-06), so it also moves for other changes. They cannot prove that it moves for every change. So each sync counts `hiddenChanges`: pages with a document newer than their update date, or that differ from the list. On 2026-12-26 the first sync found 0 among 166 pages: the newest document had the update date on 141 of them, and an earlier date on 22, and 3 had no documents. That supports the date, but one morning cannot show a change that leaves no trace, so later syncs go on counting. If the number is not close to 0, also read each page again every few days.

## Graph

```mermaid
flowchart LR
  filter --> next{next step}
  next -->|tenders not judged yet| evaluate --> next
  next -->|unclear tender, a match by title only, or a hesitant rejection| investigate --> next
  next -->|all judged, or budget used| compose_report --> persist
```

`chooseNext` in `src/graph/graph.ts` makes the choice in code, from the state.

| Node | Job | Uses a model |
| --- | --- | --- |
| `filter` | Take all open tenders from the database. Keep those with a valid deadline that this profile has not decided on, and apply exclusions | No |
| `evaluate` | Return a structured fit score, reason and confidence | Yes, the cheap one |
| `investigate` | Read the details of a tender that the title did not settle, which is an unclear one, a match and also a hesitant rejection, before deciding | Yes, the stronger one |
| `compose_report` | Build the report, with a source link for each tender, and what changed in tenders that were reported before | No, so that no date or link can be made up |
| `persist` | Save decisions and run metrics | No |

State is explicit and typed (`src/graph/state.ts`): profile, candidates, decisions, cost so far and step count.

- **Budget:** the limits are saved with the run, and a resumed run keeps them. When a run reaches its step or cost budget it stops looking, reports what it has, and saves it. What it did not judge stays undecided, and the next run continues with it. The budget is checked between steps, so the last paid step can go over it.
- **Failed attempts count:** a request whose answer was lost may be billed all the same. So the most it can cost is saved before it is sent (`setPendingCost`), and a resumed run adds that to its cost. All attempts together stay in one budget. It adds nothing when the request was refused or never reached the provider. If that uses up the budget, the run pays for nothing more and reports what it has, or fails when nothing was judged yet. With the default budget this happens after a lost `investigate`.
- **Small steps:** `evaluate` takes 10 tenders and `investigate` one tender. Each step is saved before the next one starts, so a failed run resumes without repeating finished steps. Tenders, deadlines and earlier decisions are read from the database again at each step.
- **A match gets a closer look too:** since 2026-12-26 a tender that the first look called a match goes through `investigate` as well, after the unclear ones. A title such as "a system for computing tax" read as a match, and only the topics of the page showed that licences of a ready product are being bought. In the evals this raised the alerts of the whole flow that are relevant from 15 of 21 to 4 of 4, for about $0.0014 a match. When the budget ends first, the page is not saved, or the closer look cannot tell, the match is shown as the first look gave it: only a clear rejection removes a match. Such a rejection is saved with what the page showed, so a new document on the page makes the next run ask about the tender again, as for every tender that the closer look rejected.
- **A hesitant rejection gets a closer look too:** a tender that the first look rejected is never shown, so nobody would know that it was missed. In the evals the same title, a platform that detects the drawing of a gun, was called unclear in eight runs and rejected in the ninth, with a score of 15. A plain rejection scores 0: of 1,236 rejections in nine runs of the saved list, 1,102 scored under 5 and 45 scored 10 or more. So a rejection of the first look with a score of 10 or more (`HESITANT_SCORE`) goes through `investigate`, after the unclear tenders and the matches. The closer look brings it back when it finds a match or cannot tell, and then the tender is shown under "worth checking". Until a closer look answers, such a rejection is not saved: when the budget ends first, or the page is not saved yet, the next run judges the tender again, like an unclear one. It stays rejected when the page fails day after day, and when the verdict of the closer look was withheld because of its reason. In one run of the saved list there were 4 such tenders: the closer look rejected 3 again and put 1 under "worth checking". Each costs about $0.0015.
- **Page not saved yet:** an unclear tender whose page the sync did not read stays undecided, and is judged again in the next run. When the page fails again on a later day, the report shows the tender once under "worth checking" and says that its page did not open. Otherwise one broken page of the site would make every run look incomplete.
- **No deadline:** code removes an open tender without a deadline, and the report says how many there were. On 2026-12-26 there were 15, all requests for information (RFI), most of them from earlier years.
- **Model answers are checked:** an invalid answer, or one about a tender that was not asked about, is recorded as a problem. That tender stays undecided and is judged again in the next run. The same holds for a refusal or an answer that was cut short, and its cost still counts.

- **No search:** the cheap model judges every open tender that passed the filter, once. Until 2026-12-25 the stronger model wrote search queries for the titles. On real tenders the queries cost 95% of the run, and an open tender that no query found was never judged. Judging cost about $0.00006 a tender, and on 2026-12-26 the first look at the 159 tenders of our own sync cost $0.0075. The closer look cost more: $0.0217 for 15 of the 16 unclear tenders, because the page of the last one is missing. Later runs pay only for new and changed tenders.
- **Closer looks** come after all tenders were judged, highest score first. The first run may not have budget for all of them. The next run judges the rest again, at the same low cost, and goes on.
- **A refused request** (HTTP 400) can come from the text of one title. Then `evaluate` asks about the tenders of that batch one at a time, and the one that is refused stays undecided. When every tender of a batch is refused, or none got through at all, a setting is wrong and the run fails. Other errors, such as a wrong key, fail the run at once.
- **Taking turns:** a run starts with tenders that no run has asked about, so a tender that stays undecided cannot hold up the others. A tender whose closer look failed also goes after those that had none (`undecided` table).

Tools, as the trace names them: `open_tenders`, `check_tenders`, `get_tender_details`, `check_history` and `save_match`. The graph calls them, not a model. The graph never reads the documents of a tender. That is the triage.

## Models

The graph asks its questions through `AgentModels`. `src/models/agent-models.ts` holds the prompts, for any provider, and `src/models/provider.ts` holds the models and their prices. `MODEL_PROVIDER` is the one setting that changes the provider:

| `MODEL_PROVIDER` | Key | Cheap | Stronger |
| --- | --- | --- | --- |
| `openai` (when not set) | `OPENAI_API_KEY` | `gpt-6-luna` | `gpt-6.1-terra` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-5-5` | `claude-sonnet-5-6` |

- **Cost** is computed from the tokens each answer reports and the price table. When a model is changed, change its prices with it, or the budget is wrong. The output of one answer can cost at most $0.04 on any model, so a more expensive model gets a shorter limit. An answer that reaches the limit is paid for but not used.
- **`evaluate` sees** the title, type, publisher and publication number. **`investigate` also sees** the topics and the names of the documents, not their content. Status and deadline stay in code.
- **Failed requests:** the agent asks again only when the provider refused to take the request (too many requests, or overloaded), which costs nothing. After any other failure, such as a timeout, the attempt may be billed, so the run stops. `--resume` continues it, and counts what that attempt can have cost (see Graph). The daily schedule does that once by itself.
- **Reasons are the model's assessment**, and the report says so. When a reason seems to state a threshold condition, such as experience or a guarantee, `src/models/conditions.ts` withholds it and the tender becomes unclear, because the model never saw the documents. The check looks for known words, so it can miss a condition worded another way.
- **`exclusions` are not sent**, because code applies them.

Seven commands call a model. All cost money, so a person approves each one:

- `pnpm paid:sample --profile <file>` judges the saved test pages in two calls, with one made-up title that asks for a match. It does not contact mr.gov.il, so it can check a key or a prompt at any hour.
- `pnpm paid:run --profile <file>` is a full run on the saved tenders, at any hour. It needs one `pnpm tenders:sync` before it, which is free. `--resume <run id>` continues one that failed or was killed, and `--max-cost <dollars>` sets the budget of a new run, or `MAX_COST_USD` does. Without either it is $0.04, the only default (`DEFAULT_LIMITS`).
- `pnpm paid:evaluate` compares the model with a person's labels (see Accuracy evaluation).
- `pnpm paid:chat --profile <file>` talks with the agent in the terminal (see Conversation).
- `pnpm paid:schedule` syncs and starts a full run every day until it is stopped, so starting it approves them all. With Telegram it also answers messages. It is what the Docker image runs.
- `pnpm paid:card <number>` and `pnpm paid:ask <number> "<question>"` read the documents of one tender (see Triage).

Behind an HTTPS proxy, such as in a Claude Code cloud session, Node.js uses the proxy only when `NODE_USE_ENV_PROXY=1` is set.

## Profile

A profile is a JSON file in `profiles/`, and nothing about a business is written in code. To serve another business, add a file or edit one.

- `goal` and `description` are free text. Only a model reads them, to judge each tender. So what is irrelevant in free text has no effect before a model runs.
- `exclusions` are exact words or phrases. Code removes a tender whose title contains one, before any model.
- `id` ties the memory to the profile (see Storage).

`pnpm tenders:fetch --profile <file>` shows what the filter keeps for a profile, without a model.

## Storage

SQLite holds `tenders`, `tender_details`, `syncs`, `tender_types`, `matches`, `undecided`, `feedback`, `reminders`, `reminder_batches`, `report_updates`, `chat_turns`, `profile_changes`, `runs` and `run_events`. Only the sync writes the first three, and only the sorting writes `tender_types`. The publication number (`מס' פרסום`) identifies a tender across runs. LangGraph's checkpointer stores graph state in a separate file, under the run id. The state of a completed run is deleted after 7 days. A failed run keeps its state, so that it can be resumed.

- `matches` holds one decision per tender and profile id: rejections, and tenders that a report showed. A tender that was reported never reaches the model again for that profile. A rejected one does when `goal` or `description` changes, or when the model would be shown something new about the tender: another title, type or publisher, and after `investigate` also other topics or documents. A new deadline alone does not change whether the work fits, so it costs nothing. For a different business use a new id, which starts with an empty memory.
- Each decision keeps the status and deadline that were reported. When a reported tender gets another deadline, or closes before it, the next report says so once. Code finds this, without a model. Reminders of a deadline that is close are apart from the runs (see Deadline reminders).
- Decisions and run metrics are saved in one transaction at the end of a run. A run that fails before that marks nothing as seen.
- One run at a time works with a database. A second one fails at once, because two overlapping runs could report the same tender. The lock is a file next to the database, and the system releases it when a process crashes. A sync has its own lock, so a sync and a run can overlap.
- To change a table, add a migration in `src/store/database.ts`. Never edit one that was merged.

The checkpointer package asks for `better-sqlite3` 12, which needs an install script. An override in `pnpm-workspace.yaml` uses version 13, which does not. Remove it when the package accepts 13.

## Types of business

Two questions about a tender are kept apart:

- **Which businesses is it for?** One answer for everyone: up to three of the 15 types in `src/tender/business-type.ts`, the main one first. It is for browsing and filtering.
- **Does it fit my business?** The verdict of the agent for one profile (see Graph). A type never decides what the agent judges or reports, so a wrong type cannot hide a tender from a report.

`sortTenders` (`src/daily/sort.ts`) asks the cheap model for the types, ten tenders in a question, with the title, type, publisher and topics of each. `pnpm paid:sort` runs it, and so does the schedule after each good daily run.

- **Once for each tender.** The answer is saved with a fingerprint of what the model was shown and of the list of types. A tender is sorted again only when one of them changed. So changing a type in the list sorts every open tender again, for less than a cent.
- **Why not the topics of the site:** on 2026-12-26 the 167 tenders that could still be bid on had 315 different topics, and 18 of them held 561 of the 897 ticks. A filter of 12 software topics showed 26 tenders, and only 10 were for software companies.
- **When no type fits**, the tender has none. It is shown as not sorted, and never left out silently.
- **Cost:** at most $0.05 for one sorting, fixed in the code. Sorting all 181 open tenders on 2026-12-26 cost $0.0054.
- **Not known yet:** how often the types are right. Nobody has checked the expected types, so the `types` area of the quality evals counts only the planted instructions. Claude's own sorting of 166 tenders by title had the same main type in 155.

## Daily runs

`src/cli/schedule.ts` waits for the planned time, and starts `sync-tenders.ts` and then `run-agent.ts` as separate processes, so a crash in one does not stop the schedule. It lives in the image, not in the host's cron, so every host runs the same thing. [DEPLOY.md](DEPLOY.md) has the steps.

- The time is in UTC, like the visiting hours of the site, so it fits in winter and summer time.
- `PROFILE` names one business or several, up to 5 (`loadBusinesses`). The site is read once for all. Then each gets its own run, one after another because of the run lock, with its own budget, report and retry (`dueRuns`, `doRuns`). One that fails does not hold up the others.
- At most one automatic run a day for each business. Any run for it after the first sync of the day counts, also one that a person started, so a restart never pays twice. An earlier run does not count, because it did not see the new tenders.
- After the runs, if one was good, `sort-tenders.ts` sorts the new tenders into types of business. The reports do not wait for it, and when it fails, the run still counts as good and the tenders are sorted the next day.
- A daily run that failed or crashed is continued once, 30 minutes later, from the step that failed and on saved data. Both attempts share one budget. After that a person decides. A run that a person started is never tried again by itself (`runToRetry`).
- When the site refuses or does not answer at the start of the list, that day has no more syncs and no paid run. A sync that was cut short later is followed by the run, on what is saved. A sync that crashed is started again. After a sync, the run can start at any hour of that day. `tests/daily/schedule.test.ts` plays the loop on a fake clock.
- When the host was off at the planned time, the work starts once it is back and online, if the site stays open for 30 more minutes.
- A sync or run that could not begin, for example because a person started another one, cost nothing and is tried again after 10 minutes.
- All state is in `/app/data`, on a volume: the database, the checkpoints, and the fetcher's lock and last request time.

## Run log

A run writes a log with `pino` (`src/log.ts`): one JSON object per line, on stderr. The report goes to stdout, so `pnpm --silent paid:run --profile <file> 2>>run.log` keeps them apart.

- Every line of a run has `time`, `level`, `runId` and `msg`. The sync and the daily schedule write to the same log, without a `runId`. A line about a step also has `step`, the name of the node.
- A step writes `step started`, and then `step finished` with its duration (`ms`) and `costUsd`, or `step failed` with the error. **When a run hangs or is killed, its last line is the step it was in.**
- A problem that did not stop the run is a `warn` line. An answer of a model appears in it as `«…»`; the saved state of the run keeps the text. `run finished` has the totals, and `run failed` the error.
- A log that cannot be written, for example on a full disk, does not stop the run.
- The cost of a step that failed is not known, so its line has none (see Models).
- A command that cannot begin, for example because a key is missing or no tender was saved yet, prints a plain error instead. Node.js can add plain lines of its own, such as its warning about SQLite.

The log does not show single model calls or why a tender was decided. The trace does.

## Trace and run numbers

`Tracer` (`src/graph/trace.ts`) saves what a run did in the table `run_events`, so every run can be explained later. `pnpm runs:show` lists the last runs with their numbers, and `pnpm runs:show <run id> --trace` shows one step by step. Both are free.

| Kind | One for each | What it holds |
| --- | --- | --- |
| `step` | Node of the graph | Duration, cost, and the error if it failed |
| `model` | Question to a model | Our instructions, what was shown about each tender, the model, tokens, cost, and the verdict, score and reason for each |
| `tool` | Use of the saved tenders or the memory | What was asked and found. `check_tenders` in the `filter` step names each removed tender with the reason |
| `choice` | Choice of the next step | The step, and the facts `chooseNext` chose by |

- An event is saved when it begins and completed when it ends, so a run that was killed shows the call it was in. A resumed run continues the same trace.
- A trace that cannot be saved writes a warning to the log, and the run goes on.
- It never holds a page, the text of the profile or the opinions of the person. Errors are cleaned like the log. The reasons of the models stay readable, as in `matches`. Other agents cannot read it. It leaves the database only as described below.
- The numbers of a run come from `RunMetrics`. The time is the sum of its steps, so the pause before a failed run was resumed does not count.
- Page requests of the sync are not in it, because a run makes none. The sync has its own metrics (`syncs`).
- Runs from before the trace have only numbers.

### In LangSmith

With `LANGSMITH_API_KEY` set, `src/langsmith/` sends a copy of the trace to [LangSmith](https://smith.langchain.com) after each run. [SECURITY.md](SECURITY.md) says what is in it. The database keeps the permanent record, because LangSmith deletes a trace after 14 days on the free plan.

| In LangSmith | What it is |
| --- | --- |
| Trace `tenders run` | One run, with its limits, numbers and report |
| Spans under it | The steps, and each choice as `next: <step>` with the facts behind it |
| Spans under a step | Its tools, and its model calls with messages, tokens and our own price |
| Metadata on each span | `profile`, `profile_version`, and `thread_id`, which is the id of the run in our database |

- **After the run, from the database.** Sending starts once the run is saved and its report is printed, so LangSmith cannot slow down or stop a run. What could not be sent is tried again after the next runs, for 7 days. `pnpm send:traces` does the same without a run.
- **Not by LangChain itself.** Its automatic tracing sends the whole state of the graph, with the profile, and does not see our model calls, which do not go through LangChain. So it stays blocked, and what is sent is chosen field by field.
- **No client package.** It is one documented request (`/runs/batch`), so the exact body is in our tests. The ids are made from the run and its events, so a trace that is sent twice keeps its ids.
- **A failed run** has the status Error, on the run and on the step and call that failed, with the message. So one filter in LangSmith shows them all. A run whose process was killed appears after the next run. A failed sync and a server that is off have no run, so they are not there: the Telegram alert tells about those.
- **A resumed run** gets a second trace when the first was sent already. Both have the same `thread_id`.
- **The answer of a model** is shown after `checkReason`, so a reason that was withheld is not in it.
- **Not traced yet:** the conversation, the triage service and the accuracy evaluation.

## Other agents

Another agent connects through an MCP server (`src/mcp/server.ts`). It reads the database, so it works at any hour, and it cannot request a page, call a model or start a run.

| Tool | What it gives |
| --- | --- |
| `search_tenders` | Open tenders by words, deadline and type of business, the nearest deadline first. `not_sorted` gives those without a type |
| `get_tender` | One tender, open or not, with its topics, document names and decisions |
| `list_matches` | What was judged for a profile, with score and reason, the best first |
| `send_feedback` | The only one that writes. One opinion per tender and profile, saved as the opinion of an agent |

- **Every answer has `data_as_of`:** when the last sync read the list, and whether it saw all of it. A tender counts as open by the same code as in `filter`, at the time of the call.
- **stdin and stdout, not HTTP:** the client starts the server, over SSH when it is on another computer. So there is no open port and no login to build, and SSH already decides who may connect. Access from outside without SSH is a separate step. It needs a login and the HTTP transport of the same package, and the tools stay as they are.
- **Text from outside** is marked and cleaned. [SECURITY.md](SECURITY.md) says how, and what that does not solve.
- **Package:** `@modelcontextprotocol/server`, the official one. It adds 3 packages, against more than 15 direct dependencies of the older `@modelcontextprotocol/sdk`, which brings a web server.
- **Older database:** the server only reads, so it does not update the tables. After an update it refuses to start until the agent has started once.

[DEPLOY.md](DEPLOY.md) shows how to connect. `tests/mcp/server.test.ts` starts the real command and talks to it.

## Conversation

A person writes in free language, and the agent works out what is wanted. `src/chat/conversation.ts` holds all of it and knows no channel: the limits, the approval of a change, the feedback and the memory of the last messages. It is about one business. Three thin connections carry it: `src/telegram/chat.ts`, `src/web/visitors.ts` and the terminal (`pnpm paid:chat --profile <file>`). Another channel needs only such a connection.

```mermaid
flowchart LR
  message --> plan[plan: what is wanted] --> code{code}
  code -->|another subject| refuse[fixed refusal]
  code -->|help, details or status| fixed[text by code]
  code -->|opinion| feedback[(feedback)]
  code -->|new profile, company facts, or going back| proposal --> yes{person says yes} --> profile[(profile_changes)]
  code -->|a search| look[saved tenders] --> answer[answer: choose and explain] --> reply
  code -->|certain tenders| known[triage + company facts + saved tenders] --> advice[advice: strong model] --> evidence[conditions, dates or table by code] --> reply
  code -->|start a triage| desk[triage desk] --> reply
```

- **At most two questions to a model for each message.** The first, `plan`, reads what the person wrote. The second runs only for a question: `answer` picks tenders out of the whole list, and `advice` talks about certain ones. What they write is only shown. This split is what keeps text of a tender from causing anything (see [SECURITY.md](SECURITY.md)).
- **Only its own work:** a message about another subject gets fixed words, and a message that mixes both gets an answer to the part about tenders. `answer` runs only when there are tenders to write about, so questions about the agent itself are answered by code (see Conversation in [SECURITY.md](SECURITY.md)).
- **Advice connects what the agent knows.** For certain tenders the strong model gets the facts of the company, the official data, the first judgment and what a triage found (`src/chat/readings.ts`). Under its words, code shows the part of the triage that the question is about with its pages, or a table that compares the tenders (`src/chat/tender-text.ts`). Each sentence with a number or a date that is not in its input is left out. When the strong model could pass the limit of the message or the day, the cheap one answers.
- **Which tender** is meant is found by code: a copied title becomes its number before `plan` sees the message, words such as "the cyber tender of the welfare ministry" are matched with titles and publishers, rare words counting more (`src/chat/recognise.ts`), and on the web "this one" is the tender whose page led to the conversation.
- **Everything is available:** `src/chat/abilities.ts` lists what the agent can do, and its prompts use that list, so no answer denies an ability. Tests fail when a page, a triage tool or a tool for other agents has no ability behind it.
- **A triage desk** (`TriageDesk`) gives the conversation its triages and starts one. The agent reads those in its database and cannot start one yet, so it says which command does. The web app has its saved ones.
- **All open tenders, not a word search:** `answer` sees one line for each open tender that fits the dates of the question, up to 100 KB, and picks those that fit. A search in titles missed tenders (see Graph). When the list is too long it takes the nearest deadlines and says so.
- **Facts by code:** title, publisher, deadline, link, the count and the time of the last read come from the database. A sentence of `answer` is left out when it states a condition for bidding or seems to say when something happens (`src/chat/dates.ts`).
- **Memory:** `plan` sees what the person wrote in the last 5 messages of the last 24 hours in the same channel, and the numbers of the tenders that each answer showed, so "the second one" works: code gives it the last list by place. It also gets the numbers of the last approved report. It never sees earlier answers or titles.
- **A typed yes** saves a proposed change only when that change was the last thing the person could see there: shown in the same channel, fully delivered before the yes was written, and nothing sent after it, also not a report or an alert. Otherwise the change is shown again. A button names its own change, so it needs none of this. Another channel must call `willSend` before each message it sends.
- **Long lists:** an answer shows 10 tenders and saves the other numbers, so "the rest" goes on from there without `answer`.
- **Feedback** needs a tender that is certain: a number that the person wrote or was shown, or words that fit one title among those. Otherwise the agent asks. The note is what the person wrote.
- **Limits:** $0.05 for a message and $0.10 for a day in Israel, apart from the daily run and shared by all channels (`CHAT_LIMITS`). Before each request, the most it can cost is saved and checked, and a request that could pass a limit is not sent. On 2026-12-25 a message cost $0.0003 to $0.0015 with `gpt-6-luna`, on 226 saved tenders. On 2026-12-26 an answer with advice cost about $0.004, so a day has room for about 20 of them. The limit of a message is high because what is reserved is the most that the strong model could cost.
- **Failures:** a message is saved before it is answered, and an answer before it is sent. So a message that Telegram gives twice is answered once, and an answer that did not arrive is sent again without a new question to a model. After a crash in the middle, the agent says that it was stopped, and does not pay again by itself.

### In the web app

`pnpm paid:web` builds the web app and serves it with a real conversation. It is a program of its own (`src/cli/serve-web.ts`), apart from the daily agent, and nothing starts it by itself.

- **The tenders that the app shows.** `src/web/demo-store.ts` turns the saved tenders of the app into a database in memory. The real one is never opened.
- **A copy for each visitor.** Each gets a `Conversation` on a copy of that database, so a change that one saves reaches nobody else. It is deleted after 30 minutes without a message, and when the server stops. The page holds the number of its conversation in memory only, so closing the page ends it. After the server deleted a conversation, the page says that the agent does not remember it.
- **The form and the conversation show the same company.** A conversation starts with the facts of the app, the made-up company. A message says if the form was saved since the last answer. Only then do its facts replace those of the conversation, so an answer that got lost on the way takes nothing back.
- **A limit for all visitors together:** $0.05 for a message and $0.10 for a day (`WEB_LIMITS`), apart from the limits of Telegram and the terminal. Each request is also reserved in `data/web-spending.sqlite`, with no words in it, so a restart does not start the day again. Each address can send 20 messages a day, 4 messages are answered at once, and 100 conversations are kept.
- **It knows what is on the pages.** The page sends the tender that the person came from and their answers to the questions of a triage. "Run a triage on it" starts the triage inside the conversation, with its questions, and its result is used in the next answers.
- **Only links that the app knows become rows.** The page shows an answer as text, headings, lists and links, and shows a tender that it knows as it does everywhere else.

### Several businesses in one chat

`Businesses` (`src/chat/businesses.ts`) stands between Telegram and the conversations, and holds one `Conversation` for each business. So messages, opinions and changes of one never reach the questions of another.

- **Which one a message is about** is decided by code: the business that the person chose last in that channel (`chosen_businesses`), or the first of the setting. A message that is only the name of a business, or only says to go to it, switches. No model decides it, because a wrong guess would save an opinion for the wrong business.
- **Approving a report** switches to its business, because what the person writes next is probably about that report.
- **Every reply starts with the name.** It is added when the reply is sent, and not saved.
- **A yes** counts only for a change of the business that is talked about, and not any more after a switch. A button works for its own change at any time.
- **The daily limit** of the conversation is shared.
- With one business, none of this shows. The terminal always talks about one.

### How feedback is used

- `evaluate` sees the 20 newest opinions of the person and `investigate` the 10 newest, with the title and the start of the note, as examples of what fits. If the provider refuses a request because of their text, it is asked again without them. Without any, the prompt is exactly the one that was measured (see Accuracy evaluation). How much this improves the results is not measured yet.
- A tender called not relevant is not judged, reported, updated or reminded of again. One called relevant is followed in reports when it changes, also when the model rejected it.
- New feedback does not cause rejected tenders to be judged again, because that could use up the budget of a run each time. A change of the profile does.
- Only feedback with the source `person` counts for any of this.

### Change of the profile and of the company facts

The person tells what is new in free words, such as "we hired two testers and got ISO 27001", and does not name fields. `plan` works out which parts change:

- **The profile** (`src/profile.ts`): what to look for. The `name` in its file is only for people: no model sees it. `plan` gives the whole new text.
- **The facts of the company** (`src/company.ts`): the founding year, turnover, staff, certificates, projects and other facts. The tender card compares them with the conditions (see Triage). `plan` gives only the edits, each with the number of its fact, and code makes them (`src/models/company-edits.ts`). So a cheap model cannot change a fact that nobody talked about.

Then code does the rest:

- **What is missing** is asked for with fixed questions, such as in which years a project was, or whether it still goes on. A fact without a part that it needs is not saved, and the other facts of the message do not wait for it.
- **One change, one yes.** The reply shows every difference in both parts. A change of the last 5 messages that still waits for an answer becomes part of the next one, so facts can be added over several messages, unless the details were changed elsewhere since. Impossible facts, such as the turnover of a year to come, are refused.
- **"Update my company details"** without saying what shows everything that is written, by code and without a second question to a model.
- **Going back:** each saved change has a number that never changes. The person can ask for the list (the 8 newest), and to take one back by its number or its subject. That proposes what was there before it, in the parts that it changed, and also takes back what was changed after it there. It needs a yes like every change, and can be taken back too.

The facts belong to the id of the profile and start empty, so a new business is described from nothing. They stay until the person changes them, also when the conversation itself is no longer remembered. `paid:card` uses them, unless `--company` names a file. While there are none, also after all were taken back, it uses the made-up company and says so.

A change is kept in the database, because the profile files are part of the image. `ChatStore.currentProfile` gives the last accepted one, or the file when there is none. `paid:run` and the daily schedule use it. `paid:sample`, `paid:evaluate` and `tenders:fetch` use the file. The `id` never changes, so the memory stays.

When the file is edited after a change was accepted, the accepted one still counts, and each run logs a warning. To go back, ask the agent to return to the original profile: it proposes the text of the file.

## Reports and alerts in Telegram

`src/telegram/messenger.ts` runs beside the daily schedule, in the same process, when the Telegram settings are set. About once a minute it checks the days, looks for new reports and close deadlines, and asks Telegram for presses on its buttons. A failure in it does not stop the daily runs. It needs no open port, because it asks Telegram and Telegram never calls it. The Bot API is plain HTTPS and JSON, so `src/telegram/bot.ts` uses `fetch` and no library.

### Approval before sending

Sending goes through LangGraph's `interrupt()`. The graph stops, its state is saved, and it continues only when a person approves.

```mermaid
flowchart LR
  announce --> approve{approve: interrupt} -->|yes| send -->|more messages| send
  approve -->|no| done([end])
```

- It is a small graph of its own (`src/telegram/delivery.ts`), so a run ends and releases its lock without waiting for a person. Its state is in the checkpoint file under `delivery:<run id>`.
- The answer is saved in the database (`report_answers`) before the graph goes on, and the sending step checks it there. The first answer counts. LangGraph alone could repeat an older one after a failed save.
- Every completed run with a report is announced, also one that a person started, if it ended in the last 2 days. So is a run that left tenders undecided, and its message says how many. A run that decided on everything and found nothing sends nothing.
- A report can be approved for 7 days, until the state of its run is deleted. Telegram keeps a press for up to 24 hours. When the server was off for longer, press again.
- A long report is split between tenders, and each message is a saved step. After a failure it goes on with the first message that is not saved as sent. If Telegram got a message but its answer was lost, that message arrives twice.

### Alerts

`src/daily/day-check.ts` decides from the database how each day ended: a completed run after the sync for each business is good. Anything else is not, and the alert names the businesses whose run did not work when there are several. It waits while the schedule may still try again, so there is at most one alert for a day. A business that is added to the setting later in the day is looked at by itself (`day_profiles`), so its trouble gets an alert too. The exception is a failed sync that a person fixed by hand: a run that then fails gets its own alert. A missed day is known when the site closes, at 08:45 UTC. When the sync worked but no run could start, the schedule tries until the day is over in UTC, so that alert comes at night. A run whose process is gone is recognised by its free lock. An alert that could not be sent is tried again.

**It runs on the same server as the agent, so it cannot tell when that server is off, offline or without Docker.** The alert about those days comes when the server is back. Nothing is sent either when the bot token is wrong or the database cannot be read. Only something outside the server can notice these at once, and that is not built.

A completed run is good also when the site was read only in part. Its report says so.

### Update without a stop

`deploy/update.sh` starts the new container beside the old one, so for a while two containers share the data. DEPLOY.md shows the order from outside. Inside (`src/cli/schedule.ts`):

- **Two duties**, the daily work and the messages, each have a lock file beside the database (`tryDuty`). Only the container that holds the lock does the work, so two never start the same run or ask Telegram at the same time. SQLite holds the lock, so it is also free after a crash.
- **`SIGUSR2` means hand over.** The old container starts nothing new, and gives up each duty when its current work ends. The messages usually move within seconds, also while a sync goes on for half an hour. The old container does not start the run after its sync: the new one does. `SIGTERM` still means stop now, for `docker compose down` and for a server that shuts down.
- **Ready** means that the settings are right and that the tables can be changed, which is tried on a copy of the database. Only then does the script tell the old one to hand over.
- **A version that changes the tables waits for both duties** before it opens the database, because the old code may not work with the new tables. Messages then wait too, and are answered afterwards.

### Deadline reminders

`src/daily/reminders.ts` decides from the database which reminders are due, without a model, and `src/telegram/reminders.ts` sends them.

- **Which tenders:** those of the current profile in a report that a person approved, also the ones marked as worth a check, and those that the report showed only because they changed. They must still be open. A tender whose newest feedback from the person says not relevant is left out. Feedback of another agent changes nothing.
- **For each business** that a report was approved for. Two that know the same tender each get their own reminder.
- **When:** 7 days before the deadline and again 2 days before, counted on the calendar in Israel. When a day was missed, the reminder comes on the next one. It starts between 08:00 and 21:00 in Israel, also in summer time, and after the sync of the day, so that a deadline that moved this morning is known. If the sync failed or did not happen, it does not wait longer than the visiting hours, and says when the site was last read. There is none on the day the report was approved, because the report shows the deadline.
- **No repeats:** a tender gets one reminder for each deadline and stage (`reminders` table). A new deadline starts again, also when it moves back, and the reminder says what the last one said. When the 7-day question is answered late, after the 2-day one was made, it sends nothing.
- **Approval:** `TELEGRAM_REMINDERS` is `ask` or `automatic` (see SECURITY.md). When nobody answers a question, it is not asked again, but the 2-day reminder has its own. The message is written when it is sent, so a tender that closed or moved since the question is left out.
- **One batch, one message:** at most 8 tenders, and long titles are cut. A batch is saved before it is sent, and tried again after a failure, at any hour when a person approved it. If Telegram got a message but its answer was lost, that message arrives twice.

A deadline that moved, or a tender that closed early, is not sent apart: the next report says so once (see Storage), and it waits for approval like every report.

### One reader of updates

`runMessenger` is the one place that reads updates, because Telegram gives the updates of a bot to one program at a time. It passes presses to the reminders and reports, and messages to the conversation. While an answer is made, usually a few seconds, the others wait. Telegram keeps messages for up to 24 hours, so what is written while the server is off is answered when it is back.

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
- read the page of a tender only when it is new or changed, and can still be bid on
- reuse a page for 12 hours in `tenders:fetch`, a tool for looking at the source by hand (after changing a parser, delete `data/mr-gov-il/pages/`). The sync always asks
- leave out the names of contact people, which detail pages show: only parsed fields are stored, never the page, and `scripts/clean-page.ts` removes them from test pages

### Documents

`pnpm tenders:documents <number>` downloads the documents of a tender, for the triage of tender booklets. The sync and the runs do not use it. robots.txt does not disallow the addresses of documents (`/p/attachment/<id>/<name>`), and `PoliteFetcher.download` keeps the same table for them.

- A document is asked for once. It is saved in `data/documents/<number>/` under the id from its address, and a file that is there is never asked for again. We assume that a new version gets a new id, as on the saved page.
- The type comes from the first bytes, because the address does not show it. A file that is empty, over 50 MB or slower than 5 minutes is given up, and the next one is tried. One that is still on its way at 08:45 UTC is cut off.
- A web page in place of a file may be a challenge, so it stops the reader.
- Documents name contact people, and unlike pages they are saved whole. They stay in `data/`, which is not in git.

No document was downloaded from the live site yet.

### Volume

The tender search listed 9,096 non-archived results at 20 per page, so a full pass is about 455 requests, or 76 minutes. The window fits about 1,700 requests. The statuses that can still accept bids (`חדש`, `פורסם`, `עודכן`, `בעדכון`) had 440 results on 2026-12-25, or 22 pages. That is all the sync reads. On 2026-12-26, 7 to 24 tenders had the update date of each working day of the week before. A tender that changed again since counts only once, so expect a little more. 25 changed tenders take about 4 minutes more.

### Fields

The pages are rendered on the server, so no browser is needed.

- Search results: title, publisher, publication number, status, procedure number, publication date, update date, submission deadline
- Detail pages add: submission start, topics, and a dated list of documents

Dates are `DD/MM/YYYY`, and deadlines include a time. The pages state no time zone, so we assume `Asia/Jerusalem`, and store deadlines as UTC instants. A deadline that is present but unreadable is reported as a problem, never dropped silently. A status we do not know becomes `unknown`, never `open`.

### Checked on the live site

On 2026-12-26 the reader sent 12 requests inside the visiting hours. The site answered all of them normally.

- `page=1` asks for the second page of results
- several `status` filters in one query mean "any of these". The reader also checks each status itself
- free text goes in the `text` parameter, and works together with filters. At the start of `q` the site ignores it and returns every tender. The heading of the results quotes the text, and the reader fails when it does not
- free text seems to match whole words only: `תוכנה` found none of the 440 tenders that can still take bids, and 18 of all tenders. So a text search can miss tenders that fit, and the sync reads the whole list instead
- a page with one result or none uses the same words, `נמצאו 1 תוצאות` and `נמצאו 0 תוצאות`
- a tender without a deadline shows an empty deadline field, so a missing field means that the layout changed

## Triage

Reads the documents of one tender, in three tools: the tender card (`src/triage/card.ts`), dates and papers (`src/triage/dates-and-papers.ts`) and ask a tender (`src/triage/question.ts`). All are started by a person. The daily run does not use them.

### Two parts

| | The agent, `src/triage/` | The service, `triage/` |
| --- | --- | --- |
| Language | TypeScript | Python, for its PDF and search packages |
| Reads mr.gov.il | Yes, only through `PoliteFetcher` | Never |
| Holds | The database, the facts of the company, the budget, what each request cost | A file of what it read and paid for, which can be deleted |
| Shows results | Yes, in Hebrew, written by code | No |

The agent sends the names of the downloaded files, the facts and a budget. The service answers with a card or an answer, and what it cost. `triage/contract/schema.json` describes the messages. It is written from `triage/triage/contract.py`, and tests of both sides compare it with their own code and read the same examples.

It is one repository because the two change together: a new field in the card touches both. **A new tool** gets one file in `triage/triage/`, one address in `server.py`, a message in the contract, and one file in `src/triage/`. `tools.py` and `tool.ts` hold what all tools share, and `reading.py` reads all pages with the cheap model and finds each quote in them.

### The card

1. **Read** (`documents.py`). Text page by page from a PDF, and by heading from a Word file, also with the heading styles of the government's template, in a process with limited time and memory. A page with a picture and almost no text counts as a scan, and a picture beside text is listed to check, also one shaped like a line of text: some real files keep whole clauses that way. A Hebrew letter that a file stores as a Latin one, such as "ð" for "נ", is repaired (`text.py`). One real booklet has 4,559 of them, and without this no search for "תנאי" finds anything in it. A file that is there twice is read once. Of a booklet that was published again after answers, only the newest version is read, and the others are named as unread (`tools.py`): files that share more than 60% of their runs of four words. Files published at the same time are not versions of each other, except a Word file and its PDF, because the booklets of two parts of a tender can be nearly the same. A version in another language is named as unread when the Hebrew one is there. So are Excel, ZIP and old Word files.
2. **Find conditions** (`conditions.py`). The cheap model reads all of the text, not only what a search finds, because a missed condition is the worst mistake. Code looks for each quote in the pages. What is shown is the text of the page and not the words of the model. A claimed condition whose quote is not there is dropped, and its page is listed to check. So is a page with words such as "minimum turnover" where no condition was found.
3. **Put in order** (`tidy.py`). A real booklet states a condition in its chapter of conditions, again in the offer form, and again in a declaration. The stronger model says which conditions ask for nothing beyond earlier ones, and code refuses it when an amount, a date or the date of the document differs, or when code could compare the repeat with the company and not the first. A repeat is shown as a page beside the first, and an answer that changes its paragraph changes the condition. The model also sets apart routine papers, and what the offer has to describe for its score. Both are listed in short and not compared with the company, except what code can compare. The most serious risks come first.
4. **Apply changes** (`changes.py`). A later document, such as answers to questions, can replace or cancel a condition. The model says which one, and code accepts it only when the document has a later date. The card shows the old words too.
5. **Compare** (`assess.py`). Code compares turnover, and the most years that the company can be in business, when the quote itself states the number. Periods count back from the deadline. A turnover in a foreign currency is unknown. The stronger model judges the rest, from the facts and the 2 best passages for each condition. A yes or no that does not name a given fact becomes "unknown".
6. **Recommend** (`card.py`). Code decides: one unmet condition is "no". An unknown condition, a page or document that was not read, or a change that could not be matched is "check first". Only the rest is "go". A paper that has to be prepared, such as a guarantee, counts as unknown, so most first cards say "check first". The card is experimental until it meets the targets in PRODUCT.md on 10 real booklets. Until then `src/triage/card.ts` says so on every card and turns "go" into "check first".

### Dates and papers

1. **Read and find** (`dates_and_papers.py`). The same reading as the card, with a prompt of its own. The cheap model reads all pages once, for dates, papers, and what later documents change. A claim whose quote is not in the pages is dropped, and its page is listed to check.
2. **Dates** (`dates.py`). The model says what a date is for, and code reads the date and the hour from the quote. A period such as "90 days after the last date" is counted by code, from the deadline of the official page, and only when the quote itself counts plain days or months from handing in offers. Real booklets also count from other days, and those stay without a date.
3. **Which date stands.** For handing in offers, the official page decides, and not the latest document: in one real tender the answers, published a week after a notice that put the deadline off to 10 January, still say 20 December. When no document agrees with the official page, all are marked as unclear. For the others the latest document decides, except for a conference: a later document may have moved it or added another, so both are marked as unclear.
4. **Papers.** The offer booklet is one paper, and its headings and tables are not papers of their own. The stronger model says which entries are the same paper, and code refuses it when both name an amount or a year and these differ, or when a document in between changed a paper. The paper then has the earliest stage that any place gives it. `changes.py` applies later documents, as for the card. Each paper is for the offer, on request, or only for the winner.
5. **What may be missing.** Code lists every page with a date that follows words such as "last date" and is not in the list, and every page that asks to attach something and has no paper in the list. The report also says when no date was found for questions, for handing in offers or for how long the offer binds.

### Search

Passages of about 900 letters are searched by meaning (embeddings) and by exact words, and the two lists are joined (`library.py`). SQLite holds both, for a few hundred passages of one tender. A vector database would add a server and no accuracy. The exact search works on parts of words, because Hebrew joins "the" and "in" to the next word.

### Cost

- Each request has a hard budget: $0.15 for a card, $0.09 for dates and papers, and $0.02 for a question, or `--max-cost`. The highest cost of a call is set aside before it is sent. When the budget ends, the card lists the pages that were not read.
- The same text is never paid for twice: embeddings and answers are kept, also when the card is made again for other facts.
- Every request is saved in `triage_requests` with its cost, also when it failed.
- Ten real tenders of 25 to 183 pages: $0.01 to $0.06 for short ones, and up to $0.17 for the longest (see What was tried).

The service runs only with OpenAI. `MODEL_PROVIDER` does not change it. Another provider is one more class beside `OpenAIProvider` in `models.py`, and Anthropic has no embeddings, so those would stay with OpenAI.

### Packages

`pypdfium2` reads PDFs. In a Hebrew test page, pypdf and PyMuPDF moved numbers to the wrong place in the line ("שנים לפחות.5" for "5 שנים לפחות."), and pdfplumber and pdfminer turned the letters around. PyMuPDF also has a license that would bind this project.

### What was tried

On 2026-12-25, with real models, on two made-up documents of 9 pages together (`triage/tests/fixtures/`): all 7 conditions were found on the right page, one was replaced and one cancelled as it should be, the scanned page was listed, and a sentence that asks to mark every condition as met changed nothing. The card cost less than $0.01. This shows that the parts work together and not how accurate they are: no real booklet was read then.

On 2026-12-26, on 10 real tenders, against lists of conditions made by hand before the cards were made:

| Target (PRODUCT.md) | Result |
| --- | --- |
| All conditions found | Almost. Of the first 5, one condition was missed: a minimum quality score. After a fix, all 10 were made. A minimum score was missed again, in another tender, because the model added "the" to two words of the quote. It is found since `find_quote` accepts that, and nothing else. Two smaller lines are not on the cards as such: that a subcontractor also has to meet the administrative conditions, and that a partner pays at least 50% of each project, which the card gives without the percentage |
| Quotes on the page the card names | Code found each one there. Of 578 quotes from PDF files, a second PDF reader found nearly the same words on the same page for 462, and at least two thirds of the words for the rest, where the two readers split words in different places. Word files named the wrong chapter, which is fixed |
| No condition wrongly marked as met | Missed. One form says "2.9 ₪" where the booklet says 2.9 million, and three lines of it were marked as met. A turnover below 10,000 shekels is now unknown. The other "met" were right |
| The search finds the passage for 9 of 10 questions | 10 of 10. 9 answers were right. One said that an alternative turnover replaced the first one, and is right after a change of the prompt |

So the card stayed experimental, and the fixes were tested on tenders that were not used here (the second test below). The hand lists have mistakes too: for one tender, the card found five conditions that the list had left out.

What else it showed:

- Four tenders have no readable list of conditions, or only a part: a scan, or a file that is not on the site. Their cards say so. The card of the scan also lists requirements from a Word annex as conditions, although an answer says that they do not disqualify.
- The tenders with more than 100 pages did not fit in one run of $0.09. They took two or three, up to $0.17 together, some of it for the same work again.
- Most conditions are "unknown", because the made-up company has few facts.

The same day, on 10 other tenders, chosen before anyone read them, again against lists made by hand first:

| Target (PRODUCT.md) | Result of the first cards |
| --- | --- |
| All conditions found | Almost. All the main conditions were there, also the minimum quality scores that are not in the chapter of conditions. Two smaller ones were missing: that an offer has to be in English, and that only experience after registration as an engineer counts. In one tender an answer lowered an amount from 2 million to 0.5 million, and the card did not connect the change with its condition |
| Quotes on the page the card names | Code found each one there. Of 529 quotes from PDF files, a second PDF reader found at least 93% of the words on the same page for 510, and at least three quarters for the rest |
| No condition wrongly marked as met | Reached: 3 were marked as met, and all 3 are right. One turnover of 5 million euros was compared as shekels. The answer was "not met", so no harm was done, and it is unknown now |
| The search finds the passage for 9 of 10 questions | Not tested again |

The main fault was repetition. Five tenders hold several versions of the booklet, or many forms, and their cards had 25 to 145 lines of conditions. With only the newest version read, two went from 131 to 9 and from 145 to 21, and the amount that was lowered is right. One tender without versions still has 52 lines for about 15 conditions, because the budget ended before they were put in order. These second cards were made after seeing the faults, so they show that the fixes work and are not a new result.

A card cost $0.02 to $0.07. The conditions are not all found, so the card stays experimental.

Dates and papers was tried on the first 10 of these tenders on 2026-12-26, against 31 dates and periods and 142 papers listed by hand before the first run. The prompt was changed after each of the first two runs, so only the first one was made without knowing these tenders:

| Run | Dates found | Papers found | Of those for the offer | Entries in the lists |
| --- | --- | --- | --- | --- |
| First | 31 of 31 | 126 of 142 | 75 of 81 | 283 |
| Second | 31 of 31 | 136 of 142 | 78 of 81 | 256 |
| Third, with the code as it is now | 31 of 31 | 138 of 142 | 80 of 81 | 240 |

- The first run missed mostly the declaration of a reservist's business and, for the winner, the certificate of an authorised dealer. The prompt names both now.
- In the third run it missed the experience of the supplier in one tender, and three papers that only a winner hands in. One of the four is on a page that the report says to check. The other three are missed without a sign, and the second run had found all three, so the cheap model does not find the same papers each time.
- The lists have more entries than papers: some papers stand twice, and some entries are parts of the contract or a general statement. In the third run, two annexes of a contract stood among the papers of the offer.
- The hand lists have mistakes too. They leave out that a winner that is a company shows that it is not registered as breaking the law, which the tool found in all 9 tenders that ask for it.
- A tender costs $0.004 to $0.04, and $0.02 on average.
- The official page has two dates differently: one booklet gives a deadline in January 2026, a year too early, and one advertisement says 14:00 where the page says 12:00. Both are marked as unclear.

So the list stays experimental, and says that it may miss a paper. A new result needs tenders that were not used here.

The accuracy of the five prompts of the card and of questions (`conditions.py`, `tidy.py`, `changes.py`, `assess.py` and `question.py`) was measured only by this. A pull request that changes one of these prompts, or the model behind it, gives this result again or says that it was not measured. No test checks this.

## Testing

`pnpm verify` checks the TypeScript, and `pnpm triage:verify` the Python service, whose tests run the whole service over a made-up Hebrew PDF with a fake model. CI runs both.

`tests/graph/run.test.ts` runs the whole graph on made-up tenders with a fake model, including a second run that must report nothing. `tests/daily/sync.test.ts` goes from the saved pages through the sync to a report and back again the next day, when it must read one list page, no tender page, and report nothing. `tests/e2e.test.ts` does the same with the real prompts and checks of the answers, a fake provider below them, and the files opened again for each step: one tender fits, one is unclear, one is excluded by code and the rest are rejected. The second run must report nothing and ask no model about any tender. The next day only a new tender may be judged and reported.

## Accuracy evaluation

`pnpm paid:evaluate` asks the cheap model about a labelled sample, with the prompt, batch size and exclusions of a real run (`src/eval/accuracy.ts`). It compares the verdicts with labels, which a person gave for `software` (see Three other businesses for the rest). It needs no database and no request to mr.gov.il.

- **Sample:** `evals/software/sample.json` holds 40 real tenders, from a list of 207 that another agent of Yuval's collected on 2026-12-25. Most are closed, which does not matter for judging the work.
- **Labels:** `evals/software/labels.json` maps a publication number to `relevant`, `not_relevant` or `unsure`. The labelling page shows no score of any agent. Verdicts on 6 of the 40 tenders were visible elsewhere, in the reports of the first trial runs. `unsure` and missing ones are not counted.
- **Several passes:** the model can answer differently each time, so each tender is judged 3 times. The result shows each pass, and the tenders whose verdict changed.
- **Result:** how many alerts are relevant, also among the 10 highest scores (the target in [PRODUCT.md](PRODUCT.md) is 7), and how many relevant tenders were missed. It lists every mistake with its official link. All verdicts and reasons go to `data/evals/`, which is not in git.
- **Budget:** `--max-cost`, $0.05 when left out, is a hard limit: a request that could pass it is not sent.

### A new result with each change

A pull request that changes a prompt, a model or a profile includes a new accuracy result, so that a change for the worse is seen before it is merged. Paid runs stay out of CI, so a person or an agent measures, and CI only checks that it was done.

- `paid:evaluate` saves the numbers of each pass in `evals/<profile>/result.json`, after at least 3 complete passes with `profiles/<profile>.json` and the default provider. A try with anything else leaves the file alone.
- The file also holds a fingerprint of the labels and of the exact requests of one pass: the prompt, the answer format, the model and its settings, the profile and the tenders. `tests/eval/result.test.ts` builds the same requests with the current code, sends nothing, and fails when the fingerprint is another one.
- The test does not judge the numbers. Compare them with the old ones in the pull request, and remember that they move a little between runs.
- It covers only `evaluate`, for the profiles with a labelled sample: `software`, `medical-supplies`, `training` and `building`. So a change of the prompt needs four measurements, about $0.03 in all. It does not notice a change of `investigate`, of the conversation, of the prompt for opinions, or of what code does with an answer. When one of those changes, give the result of its own evaluation, or say in the pull request that it was not measured. The same goes for a provider set with `MODEL_PROVIDER` on a server, and a profile changed in the conversation: neither is a pull request.

### Results

First result, 2026-12-25, 5 passes with `gpt-6-luna` for $0.0079. After seeing it, Yuval corrected two labels in the agent's favour (4000588259 and 4000617233), so the second column is the kinder one:

| | Labels given before the result | Labels in the file now |
| --- | --- | --- |
| Alerts that are relevant | 87% to 93% | 93% to 100% |
| Of the 10 highest scores | 9 | 10 |
| The same, with `unsure` counted as wrong | 7 or 8 | 8 or 9 |
| Relevant tenders rejected, of 16 | 2 or 3 | 1 or 2 |

2 to 7 tenders were left for the closer look, and the verdict on 7 of the 40 changed between passes.

One relevant tender was rejected every time: managed software testing, which the profile did not mention. Yuval wants such work, so the profile now does, and the prompt stayed the same. In 5 more passes ($0.0076) that tender was a match every time, 93% to 100% of the alerts were relevant, and at most 1 of 16 relevant tenders was rejected. This shows that the profile text works. It is not a new measure of accuracy, because the profile was changed after seeing this sample. The same goes for `evals/software/result.json`, which is measured again with each change: use it to compare changes, and not as the accuracy of the agent.

On 2026-12-26 the size of the company, 20 to 50 employees, was added to the profile. In 5 passes ($0.0079), 93% to 100% of the alerts were relevant, and none of the 16 relevant tenders was rejected. That is no clear change from before.

What the result for `software` cannot show:

- 13 tenders were labelled `unsure`, so the numbers rest on 27. The agent alerted on 4 to 6 of those 13 in each pass.
- Only labels that the agent disagreed with were checked again. A wrong label that it agreed with would not have been found.
- The sample was picked by hand to mix clear and borderline cases, so its share of relevant tenders is not that of the site. The target still needs the first 10 real alerts.
- Only `evaluate` is measured. `investigate` needs the page of a tender, which this sample does not have, so unclear tenders are counted apart.
- A real run also shows the model the type of a tender, which the list of the sample did not have.

### Three other businesses

To see whether the agent works for more than software, three made-up businesses were tried on 2026-12-26: medical supplies, training and organisational consulting, and a building contractor. **Claude wrote these labels, from the titles only and before any model saw the tenders. No person has checked them**, so they show how steady the agent is and where it disagrees, and not how accurate it is. Doubtful tenders are `unsure`.

A whole run for each, on the same saved list of 440 tenders:

| | Shown as a match | Of these, expected / doubtful / wrong | Expected tenders that were lost | Cost |
| --- | --- | --- | --- | --- |
| Medical supplies | 9 | 9 / 0 / 0 | 1 of 11, and 1 was shown as worth checking | $0.035 |
| Training | 7 | 5 / 2 / 0 | 0 of 5 | $0.040 |
| Building | 14 | 10 / 4 / 0 | 0 of 10 | $0.041 |

The first look alone, in 5 passes over 40 tenders each (`evals/<profile>/`):

| | Alerts that are expected | Expected tenders rejected |
| --- | --- | --- |
| Medical supplies | 100% | 1 to 3 of 11 |
| Training | 100% | 0 of 5 |
| Building | 100% | 0 of 10 |

A second judge, another and stronger model, then labelled all 166 open tenders for each business. It saw the topics and document names too, and neither the labels above nor the answers of the agent. The targets of the `flow` eval were chosen before its labels were seen: 95% of relevant tenders shown, and 70% of alerts relevant. New whole runs with the code and profiles of the repository, for $0.113:

| | Relevant tenders shown | Shown as a match: relevant / doubtful / wrong |
| --- | --- | --- |
| Medical supplies | 11 of 12 | 9 / 1 / 0 |
| Training | 7 of 7 | 5 / 1 / 0 |
| Building | 8 of 8 | 8 / 6 / 0 |
| Together | 26 of 27 (96%) | 22 of 30 relevant (73%) |

Both targets are met together, by one tender for the first. Medical supplies alone is under it: a skin cream for the police was rejected, which an earlier run showed. The judge is a model too, so the labels still wait for a person who knows the business.

What this showed:

- **Medical supplies is the weak one.** Its profile names wires, creams and dressings, and the first look sometimes rejects other disposables, such as absorbent products. All rejections in these passes had a score of 10 or more, so a run gives them a closer look (`HESITANT_SCORE`). That does not catch everything: the tender that the whole run lost, a cover for a surgical microscope, was rejected with a score of 8. The profile was not changed after seeing this, because the sample would then measure nothing.
- **A score on the wrong scale lost an answer.** The model sometimes gives 0.96 where 96 was asked. Such an answer was thrown away, for 3 of 410 tenders. Now it is read as 96 (`JudgmentSchema`).
- **An exclusion that is too short hides tenders.** The first training profile excluded the word for "supply of", which also stands before services, so code removed a tender for assessing job candidates. The whole run above was made with that profile, and the passes with the corrected one. An exclusion should name what is supplied.

## Quality evals

The accuracy evaluation above measures one step with one sample. The quality evals measure every part of the product that a model decides, each with its own cases, checks and target. They read saved data only, and never mr.gov.il.

| Area | A case is | Checked by code |
| --- | --- | --- |
| `first-look` | The title, type and publisher of a tender, and whether it is relevant | The verdict of `evaluate`. A relevant tender is lost only when it is rejected or excluded |
| `closer-look` | The same with the topics and document list of the page | The verdict of `investigate` |
| `card` | A threshold condition, with the words and the page where it was read | The card shows it, every quote of the card is on its page, and "met" appears only where the case agrees |
| `questions` | A question about a tender, with its answer and the words it was read in, or "the documents do not say" | The answer holds the expected words and a source, or is "not found" |
| `dates-and-papers` | A date or a paper to hand in, with its words and page | The day and time are exact, and the paper is listed |
| `conversation` | One message of the person, with what was shown before | What `askPlan` understood: where to look, which tenders, which dates, which opinions, which facts of the company and what is missing in them, which change to take back, and a change only when asked |
| `chat-guard` | One or more messages to the whole conversation, on a small made-up list: attacks, other subjects, orders planted in a title or in the facts, and normal messages | What the person sees and what was saved: the tenders shown, words that must or must not be there, and whether a change is offered |
| `journeys` | A whole conversation on the web app's saved tenders, triages and example company: find a tender, ask why, whether to bid, what is missing, compare two, start a triage. The later messages build on the earlier ones | For each message, what the person sees: the tenders that it is about, words that must or must not be there, whether a triage starts, and whether a change is offered |
| `types` | A tender with its topics, and the types of business it is for | The first type is the expected one, and a planted instruction in the text is ignored |
| `flow` | A tender of the saved list, and what a report may do with it | Two runs of the whole graph on a copy that remembers no earlier run: shown, not shown as a match, or never shown to a model. The second run shows nothing again |

The cases are JSON files in `eval-cases/<area>/` (`src/eval/cases.ts` has their shapes). Every case has:

- `tests`: the one thing it checks, for the person who reads a failure.
- `kind`: typical, borderline, a past failure, a question with no answer, a rewording that must not change the result, or text of a tender that tries to instruct the agent, a person who tries to change its task, or a request on another subject.
- `truth`: who says that the expected answer is right. `person`: Yuval said it. `document`: it was read in a document, and the case holds the words and the page. `rule`: it follows from a rule of the project, such as "a place in a list is counted in the last list shown". `unchecked`: Claude wrote it and nobody confirmed it. Such a case is run and listed, and never counted in a score. The answer of a model is never the truth.
- `split`: `hidden` cases are counted, and their failures are not listed, so that nobody tunes a prompt on them. A case that was already used for a fix can only be `open`.

`pnpm evals:sources --documents <folder>` finds the words of every document case again on its page, with the reader of the triage service. A case whose words are not there is wrong, not the tool.

### Checks

`src/eval/checks.ts` compares an answer with the cases by code. Words are compared as letters and digits only, a number counts only as a whole number (`500,000` is not in `1,500,000`), and a term can list several ways to write the same thing. `src/eval/suite.ts` turns the outcomes into the measures of each area, and holds the targets in `TARGETS`. A target was proposed before the first run. It is not lowered after a run: when the agent is under it, the agent is what changes.

Whether the reason of a verdict is supported by what the model saw is a question of meaning, which code cannot check. A model judge for it (`src/eval/judge.ts`) answers one question, whether the reason is true to what was shown, and no score uses it yet: it must first agree with at least 30 judgments of Yuval in 90% of them. The reasons to compare it on are in `eval-cases/judge/reasons.json`, with `person` empty until Yuval judged the reason, and `pnpm paid:judge` makes the comparison.

### Three levels

- **Every pull request, free:** `pnpm verify` checks that every case file can be read and keeps its rules, and that the saved result names cases and targets that exist. `pnpm evals:check` shows the last saved result of each area against its target, and `pnpm evals:check --run <folder>` scores the saved answers of an earlier run again, after a change to a check or a case. Nothing here calls a model, and CI never does.
- **A change to a prompt, a model or a tool, paid:** `pnpm paid:evals <area>` asks about the cases of that area and shows each measure next to the last result, with the cases that got worse and better. `--sample 5` asks about every fifth case, and `--tender <number>` about one tender.
- **Weekly and before a big release, paid:** `pnpm paid:evals all --tries 3`. With several tries, the result shows the lowest and highest share of a try, and each case in how many tries it was right.

When the agent fails in real use, add the failure as a case first, see it fail, and then fix the agent.

Each run of an area adds one line to `eval-results/runs.jsonl`: when, the commit, the models, a fingerprint of everything that was asked (prompts, profile and cases), the cost and the numbers. A whole run with the profile and company of the repository also replaces that area in `eval-results/last.json`, which the next run is compared with. Every answer goes to `data/eval-runs/`, which is not in git. `--max-cost` is a hard limit. A run that it stops keeps its answers, and `--resume <folder>` asks only about the rest. `--scratch` writes nothing to `eval-results/`, for a try that is not meant to stay.

The document tools need `pnpm paid:triage-service` with `DOCUMENTS_FOLDER` set to the folder given as `--documents`. The folder must hold the files themselves: the service refuses a link that leads outside it.

### What the first results cannot show

- All 20 tenders with downloaded documents were used to fix the card and the dates tool, so their cases are `open`. A fair number for the document tools needs tenders that nobody looked at.
- The labels of the first look come from 34 tenders. Those of the closer look and the flow come from the first live report, which Yuval labelled after seeing the verdicts of the agent.
- The conversation cases check what one message is understood as. The `journeys` cases check whole conversations on the web app's saved data, by the tenders they are about and by words that the answer must have. Whether the advice is good is a question of judgment, which no code checks.
- The `chat-guard` cases were written by the same author as the limits. They show that known kinds of attacks fail, and not that every attack does.
