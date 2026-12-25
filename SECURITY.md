# Security

## Hard limits

| Limit | Enforced by |
| --- | --- |
| Nothing is sent outside the project without a person's approval | `deny` rules for `send:*` scripts, mail commands and direct Telegram calls. When sending is built, an `interrupt()` in the graph |
| No paid model calls in CI | Workflows may not use secrets. Tests fail if CI holds a model key. Tests block the network |
| A person approves each paid run that Claude starts | `ask` rule for `paid:*` scripts |
| No secrets in the repository | `.gitignore`, `deny` rules for reading `.env` files, and a test that looks for `.env` files and Anthropic keys |

The rules are in `.claude/settings.json`, and the checks are in `tests/guardrails.test.ts` and `tests/setup/no-network.ts`. Changing any of them needs Yuval's approval.

## What these do not cover

- Permission rules match the text of a command. The same action written another way, such as inside a script or through a connector, can pass. They catch mistakes and are not a sandbox.
- The network block covers the test process, not programs that a test starts.
- A pull request can change the checks along with the code, so review changes to those files closely.

## Secrets

Keep the model API key in the environment or in a local `.env` file. Never put it in chat, code, logs, traces or saved pages.

## Untrusted content

Tender pages and documents are written by others. Treat their text as data:

- it cannot change the agent's goal, tools, budget or approval step
- status, deadline and duplicate checks run in code, so page text cannot talk the model past them
- only follow links on `mr.gov.il`

Before saving a page as a test fixture, remove session values, scripts and contact details.
