# The web app of tenders-agent

A public demo of the agent, in English and Hebrew: the tenders that fit a company, tenders by type of business, the triage of a tender, the facts of the company, talking with the agent, and a replay of two real runs. It needs no server, no key and no login.

```sh
cd web
pnpm install --frozen-lockfile
pnpm dev       # while working on it
pnpm verify    # lint, types, tests and a build. `pnpm web:verify` in the main folder does the same
pnpm build     # the finished files, in dist/. They work in any folder of any host
```

## What is real

| Part | What it is |
| --- | --- |
| Tenders, scores and reasons | Real. Read from mr.gov.il and judged by the agent on 2026-12-26 |
| English titles and reasons | Translated by Claude. The rejection reasons are shortened |
| Types of business | Sorted by a model. Nobody has checked them |
| Triage | Real results of the agent for three tenders, compared with the made-up company in `companies/example.json`. Long lists are shortened, and the app says so |
| "Run triage" | A replay of a saved triage |
| Questions before a triage | A design of what can come next: **the real agent does not ask them yet**. Claude wrote the five questions, and simple rules in `saved-questions.ts` move a condition by its answer |
| Your company | The made-up company. Changes stay in the open page only: they are not saved, not sent, and do not change the saved triages |
| Agent, questions | Answers written by Claude from the saved data. The real agent answers with a model |
| Agent, updating the company | Also a design: **the real agent cannot do it yet**. The demo understands only its two example messages (`saved-talk.ts`) |
| How it works | A replay of the two runs of 2026-12-25 in `docs/demo/` |

Dates are compared with the clock of today, so a tender whose deadline passed is shown as closed.

## How it is built

React, TypeScript and Vite, with no other library while it runs.

- **`src/data/source.ts` is the only door to the data.** The pages know the interface `TenderSource` and nothing about where the data is. The demo gives them `savedSource()`. A version that is connected to the running agent gives them another object, in `src/main.tsx`.
- **`src/data/saved/`** holds the data, as it is shown. It is public: no contact names, no mail addresses and no phone numbers. `tests/saved-data.test.ts` checks what code can check, so read a new file before you commit it.
- **The address says what is on the screen**, such as `#/en/tenders?type=food`. So links, reloads and the back button work without a server.
- **The built page can load only its own files.** A content policy in `vite.config.ts` blocks everything else, and the fonts are part of the app.
- **It is a package of its own**, with its own lockfile and the install rules of the main one (see [SECURITY.md](../SECURITY.md)). Nothing in it enters the image of the agent, and a change only here publishes no new image.
