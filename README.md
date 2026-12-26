# tenders-agent

An AI agent that reads Israeli government tenders, decides which ones fit a small business, and writes a short report with a link to each official page.

The government publishes tenders on [mr.gov.il](https://mr.gov.il). On 2026-12-26 it listed 440 as open, and 167 of them could still be bid on. A small business has no time to go through them every day, so it misses the ones that suit it. You describe the business once, in plain language. The agent then goes over every open tender, removes in code what cannot fit, asks a cheap model about the rest, looks closer at the unclear ones and at the matches with a stronger model, and never reports the same tender twice, unless its deadline changes or it closes early.

Built with TypeScript, [LangGraph.js](https://docs.langchain.com/oss/javascript/langgraph/overview), SQLite, and OpenAI or Claude models.

> **Status, 2026-12-26:** the agent has collected tenders from the live site by itself. It has run on real tenders, but not yet on those. Its accuracy was measured on a small labelled sample. The scheduled daily runs and the first 10 real alerts are still ahead. [What is proven](#what-is-proven-and-what-is-not) says exactly what was tried.

## How it works

```mermaid
flowchart LR
  site[mr.gov.il] -->|every morning| sync[sync] --> db[(SQLite)]
  db --> filter
  subgraph agent [the agent, a LangGraph graph]
    filter --> next{next step}
    next -->|not judged yet| evaluate --> next
    next -->|unclear or match| investigate --> next
    next -->|done, or budget used| compose_report --> persist
  end
  persist --> db
  compose_report --> approve{a person approves} --> telegram[Telegram]
  db --> mcp[MCP server for other agents]
```

| Step | What it does | Who decides |
| --- | --- | --- |
| `filter` | Removes tenders that are closed, past their deadline, excluded by the profile, or already decided | Code |
| `evaluate` | Scores 10 tenders at a time by title, type and publisher: match, reject or unclear, with a reason | Cheap model |
| `investigate` | Reads the topics and document list of one tender that is unclear or a match by its title, and decides again | Stronger model |
| `compose_report` | Writes the report, with the deadline, score, reason and official link of each match | Code |
| `persist` | Remembers every decision, so that the next run does not repeat it | Code |

After each step the graph chooses the next one from what it has found and what it has spent.

## A real run, step by step

Every run saves a trace: each step, each model call with its tokens and cost, each use of the saved data, and why the agent chose what to do next. This is a shortened trace of a run from 2026-12-25. The titles and reasons are translated here from Hebrew.

```text
38 tenders, 17 removed before the model, 21 judged, 3 looked into, 3 matched. $0.0008, 11.0 s

filter  3 ms
  tool open_tenders: 38 saved tenders are listed as open
  tool check_tenders: kept 21 of 38
      removed, excluded (4): 4000626738, 4000624781, 4000624161, 4000623425
      removed, deadline_passed (13): 4000616108, 4000601342, 4000601326, 4000608080 and 9 more
  => next: evaluate  (21 not judged, 0 unclear, $0.0000 of $0.0400 used)

evaluate  4.5 s  $0.0003
  model gpt-6-luna, 1104 tokens in, 651 out, 4.5 s  $0.0003
      4000627050: match, score 100, confidence 1
        title:  Cyber incident response (IR) and digital forensics (DFIR) services
        reason: Services that the company explicitly says it provides.
      4000626228: reject, score 10, confidence 0.87
        title:  Installation, service and warranty for low-voltage and security systems
        reason: The title does not show cyber services or system integration, and the company supplies no hardware.
      ... 8 more
  => next: evaluate  (11 not judged, 0 unclear, $0.0003 of $0.0400 used)

... 2 more evaluate steps

investigate  1 ms
  tool get_tender_details: 4000623439, its page is not saved yet
  => next: investigate  (0 not judged, 2 unclear, $0.0008 of $0.0400 used)

... 2 more investigate steps, compose_report and persist
```

Then the same command ran again. The 18 tenders that were decided stayed out, so it repeated nothing, and judged only the 3 that were still unclear.

| Run | Open in the data | Removed before the model | Judged | Matched | Repeated from an earlier report | Model cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 38 | 17 | 21 | 3 | none | $0.0008 | 11.0 s |
| 2, right after | 38 | 35 | 3 | 0 | 0 of 3 | $0.0002 | 2.2 s |
| First run on our own sync, 2026-12-26 | 440 | 281 | 159 | 8 | none | $0.0291 | 105.7 s |
| The same again, right after | 440 | 439 | 1 | 0 | 0 of 8 | $0.0001 | 1.3 s |

The full files, in the original Hebrew: [trace](docs/demo/run-1-trace.txt) and [report](docs/demo/run-1-report.md) of run 1, [trace](docs/demo/run-2-trace.txt) and [report](docs/demo/run-2-report.md) of run 2.

**Where the data of the first two runs came from:** the tenders are real, but this project's sync did not collect them. 207 came from an export of Muse, another agent of the same owner, and the rest from one page of mr.gov.il that is saved here for tests. That data has no detail pages, so the closer look had nothing to read, and the unclear tenders stayed open for the next run. Where a report says when the site was read, it means the time of that export.

## What is proven, and what is not

| Claim | State |
| --- | --- |
| Judges real tenders and explains each decision | Shown in the runs above |
| Does not repeat a tender, unless its deadline changes or it closes early | No repeats in the runs above. Both are tested in CI on every change |
| Resumes a failed run without paying again for finished steps | Tested with fake models |
| Collects tenders from the live site by itself | The first sync of the live site worked on 2026-12-26: 440 tenders listed, and 166 of 167 pages read in 31 minutes. The last page is missing on the site |
| Closer look at unclear tenders | Built, and tried with a real model on one saved page. Not part of the runs above |
| Runs every day on a server, and reports on Telegram | Built and tested. Not set up yet |
| Answers questions, takes feedback and changes the profile in free language | Built and tested. Tried with a real model in a terminal, on saved tenders. Not tried in Telegram yet, and whether feedback improves the results is not measured |
| Accuracy of the first look | [Measured on a small sample](#accuracy-so-far) of 40 tenders, picked by hand |
| At least 7 relevant tenders in the first 10 real alerts, judged by the owner | **Not measured yet.** This is the target |

One thing the two runs already show: two of the three unclear tenders became a rejection in run 2, although nothing about them had changed. So a single answer is not a measure of accuracy.

### Accuracy so far

On 2026-12-25 the owner labelled 40 real tenders as relevant (16), not relevant (11) or unsure (13). The cheap model then judged all of them 5 times, for $0.0079 in total. The ranges are over the 5 passes.

| Measure | Without the 13 unsure | Unsure counted as wrong |
| --- | --- | --- |
| Alerts that were relevant | 87% to 93% | 63% to 68% |
| Relevant among the 10 highest scores | 9 | 7 or 8 |
| Relevant tenders that were rejected | 2 or 3 of 16 | |

The verdict on 7 of the 40 tenders changed between passes.

These numbers use the labels given before the owner saw any result. The owner then corrected two labels, both in the agent's favour. With those, 93% to 100% of the alerts were relevant, all 10 of the highest scores were, and 1 or 2 relevant tenders were rejected.

**What this does not show:** the sample was picked by hand from titles, to mix clear and borderline cases, and most of its tenders are closed. It covers only the first look, not the closer look at unclear tenders. So it does not predict how many real alerts will be relevant. [DESIGN.md](DESIGN.md) explains the method.

## Design choices

- **Code decides facts, models decide fit.** Status, deadline and duplicates never depend on a model, so a page cannot talk the agent past them. The report is written by code, so a date or a link cannot be made up.
- **No invented conditions.** In the daily run the model never sees the tender documents. If its reason seems to mention a requirement for bidding, that reason is withheld and the tender becomes unclear.
- **A budget that survives a crash.** A run stops looking at $0.04, and the last step can go over it. The highest possible cost of a request is saved before it is sent, so a resumed run counts it even if the answer was lost.
- **Tender text is untrusted input.** It reaches the model as marked data, apart from the instructions.
- **The conversation keeps to its work.** Code refuses other subjects and attempts to change its role with fixed words, and shows a model's words only beside tenders. Attacks and normal messages are measured together.
- **Nothing is sent without approval.** The graph stops at a LangGraph `interrupt()` until a person presses a button. The two fixed messages that are exempt are listed in [SECURITY.md](SECURITY.md).
- **A polite reader.** The site's robots.txt allows visits from 04:00 to 08:45 UTC, one request every 10 seconds. One class enforces that, and the agent itself works from the saved copy at any hour.
- **Judging everything beat searching.** The first version let a model write search queries. They cost 95% of a run and missed an open tender, so now the cheap model judges every open tender that passes the filter.

## Run it

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io).

```sh
pnpm install --frozen-lockfile
pnpm verify          # lint, types and tests. Free: no network and no key
```

To run the agent itself, copy `env.example` to `.env` and put in a model key. Then:

```sh
pnpm tenders:sync    # free. Works only from 04:00 to 08:45 UTC. The first one took 31 minutes
pnpm paid:run --profile profiles/software.json     # calls a paid model
pnpm paid:sort                                     # sorts the open tenders into 15 types of business
pnpm runs:show                                     # the last runs and their numbers
pnpm runs:show <run id> --trace                    # what one of them did, and why
```

To read the documents of one tender, with [uv](https://docs.astral.sh/uv/) installed. It is experimental. It was tested on 20 real tenders, and [DESIGN.md](DESIGN.md#what-was-tried) says what it got wrong:

```sh
pnpm paid:triage-service                           # in another terminal. Starting it is free
pnpm tenders:documents <number>                    # free, in the hours of the site
pnpm paid:card <number>                            # threshold conditions with quotes and pages
pnpm paid:dates <number>                           # every date, and every paper to hand in
pnpm paid:ask <number> "<question>"
```

To use it for another business, write another file like [profiles/software.json](profiles/software.json). No code changes. To run it every day with Docker, for one business or several, see [DEPLOY.md](DEPLOY.md).

## Find your way around

| Path | What is there |
| --- | --- |
| `src/graph/` | The graph, its state, the report and the trace of a run |
| `src/tender/` | What a tender is, and the filter that runs before any model |
| `src/models/` | Prompts, providers, prices and the cost limit |
| `src/source/` | Reading mr.gov.il |
| `src/daily/` | The morning sync, the sorting into types of business, the schedule, the day checks and the reminders |
| `src/store/` | The SQLite tables and what the agent remembers |
| `src/chat/` | The conversation in free language, for Telegram, the web app and the terminal. It also updates what is known about the business |
| `src/triage/`, `triage/` | The tender card, dates and papers, and questions about a tender: the agent's side, and the Python service that reads the documents and searches them (RAG) |
| `web/` | The web app: a demo with saved data and a real conversation, in English and Hebrew. [web/README.md](web/README.md) says what in it is real |
| `src/web/` | The server behind the conversation in the web app |
| `src/telegram/`, `src/mcp/` | Approved reports, deadline reminders and alerts, and the connection for other agents |

[PRODUCT.md](PRODUCT.md) has the scope and the success measures, [DESIGN.md](DESIGN.md) the reasoning behind each part, and [SECURITY.md](SECURITY.md) the hard limits and what enforces them.
