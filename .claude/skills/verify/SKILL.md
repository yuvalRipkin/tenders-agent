---
name: verify
description: Check a change before committing or opening a pull request. Runs lint, typecheck and tests, with no paid calls.
---

Run `pnpm verify` from the repository root. When `triage/` changed, run `pnpm triage:verify` too, and when `web/` changed, `pnpm web:verify`. Run `pnpm install --frozen-lockfile` first if `node_modules` is missing.

The change is verified when lint, typecheck and every test pass. If one fails, fix the cause and re-run only the failing part, then run `pnpm verify` once more at the end.

- Never make a paid model call or contact mr.gov.il to verify a change. Tests block the network, so use a saved page or a fake model.
- Never skip, loosen or delete a test to make it pass. `tests/guardrails.test.ts` and `tests/setup/no-network.ts` enforce the hard limits in SECURITY.md. Only Yuval can approve a change to them.
- Report what ran and what failed. If a check could not run, say so.
