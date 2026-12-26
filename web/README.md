# The web app of tenders-agent

A public demo of the agent, in English and Hebrew: the tenders that fit a company, tenders by type of business, the triage of a tender, the facts of the company, talking with the agent, and a replay of two real runs. There is no login. Without a server and a key everything works except the conversation, which then becomes a list of ready questions.

```sh
cd web
pnpm install --frozen-lockfile
pnpm dev       # while working on it, without a conversation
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
| "Run triage", also in the conversation | A replay of a saved triage, so it costs nothing |
| Questions before a triage | A design of what can come next: **the real agent does not ask them yet**. Claude wrote the six questions, and simple rules in `saved-questions.ts` move a condition by its answer |
| Your company | The made-up company. Changes stay in the open page only, and do not change the saved triages. Writing to the agent also sends them to it |
| Agent, with `pnpm paid:web` | The real conversation of the agent, with a model, on the saved tenders, the saved triages and the company of the form. Advice about certain tenders comes from a stronger model. A change of the company counts only after a yes, and only for that visitor. Each message costs money, up to a daily limit |
| Agent, on a host with only files | Ready questions with answers that Claude wrote from the saved data |
| How it works | A replay of the two runs of 2026-12-25 in `docs/demo/` |

Dates are compared with the clock of today, so a tender whose deadline passed is shown as closed.

## How it is built

React, TypeScript and Vite, with no other library while it runs.

- **`src/data/source.ts` is the only door to the data.** The pages know the interface `TenderSource` and nothing about where the data is. The demo gives them `savedSource()`. A version that is connected to the running agent gives them another object, in `src/main.tsx`.
- **`src/data/saved/`** holds the data, as it is shown. It is public: no contact names, no mail addresses and no phone numbers. `tests/saved-data.test.ts` checks what code can check, so read a new file before you commit it.
- **`src/data/chat.ts` connects the conversation.** The server writes `data-chat` on the page, and only then does the app show a field to write in. The page sends the message, the company facts, the tender that the person came from and their answers in a triage to `api/chat` on its own host.
- **The address says what is on the screen**, such as `#/en/tenders?type=food`. So links, reloads and the back button work without a server.
- **The built page can load only its own files.** A content policy in `vite.config.ts` blocks everything else, and the fonts are part of the app.
- **It is a package of its own**, with its own lockfile and the install rules of the main one (see [SECURITY.md](../SECURITY.md)). Nothing in it enters the image of the agent, and a change only here publishes no new image.
