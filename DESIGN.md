# Design

Status: the reader for mr.gov.il (`src/source/`) and the checks listed in [SECURITY.md](SECURITY.md) are built. The rest is planned.

## Graph

```mermaid
flowchart LR
  plan_search --> fetch --> filter --> evaluate
  evaluate -->|unclear tender| investigate --> evaluate
  evaluate -->|too few or too many| refine_search --> fetch
  evaluate -->|enough| compose_report --> persist
```

| Node | Job | Uses a model |
| --- | --- | --- |
| `plan_search` | Turn the goal and profile into search queries | Yes |
| `fetch` | Read tenders from the source and normalise their fields | No |
| `filter` | Keep open tenders with a valid deadline, apply exclusions, drop duplicates | No |
| `evaluate` | Return a structured fit score, reason and confidence | Yes, a cheap one |
| `investigate` | Read the details of an unclear tender before deciding | Yes, a stronger one |
| `refine_search` | Widen or narrow the queries | Yes |
| `compose_report` | Build the report, with a source link for each tender | Yes |
| `persist` | Save tenders, decisions and run metrics | No |

State is explicit and typed: profile, queries, candidates, decisions, cost so far and step count. A run stops when it reaches its step or cost budget.

Tools: `search_tenders`, `get_tender_details`, `check_history`, `save_match`, `get_profile`. `fetch_tender_document` is added only for the threshold-condition stretch goal.

## Storage

SQLite holds `tenders`, `matches`, `feedback` and `runs`. The publication number (`מס' פרסום`) identifies a tender across runs. LangGraph's checkpointer stores graph state separately.

## Approval before sending

Sending goes through LangGraph's `interrupt()`. The graph stops, its state is saved, and it continues only when a person approves.

Checked on 2026-12-25 with `@langchain/langgraph` 1.8.2 and `@langchain/langgraph-checkpoint-sqlite` 1.1.1: a run paused by `interrupt()` was resumed through a new checkpointer on the same SQLite file, and the step after the approval ran once.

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

End-to-end tests will run the graph on saved pages with a fake model: one full run, then the same run again, which must produce no new alerts.
