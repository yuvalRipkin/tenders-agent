/**
 * Everything that a person can see or do in the product, and what the agent can do about it in the conversation.
 * The product rule: a page or an action is finished only when the agent can use it too (PRODUCT.md). So
 * `tests/chat/abilities.test.ts` and `web/tests/abilities.test.ts` fail when something new has no ability here.
 */
export const ABILITIES = {
  search: 'find open tenders by subject, publisher, field of business or deadline, and show the rest of a list',
  fit: 'say why a tender fits the business or not',
  conditions: 'say whether the company can bid, which conditions it does not meet, and what is still missing, once the documents were read',
  compare: 'compare tenders and recommend one',
  dates: 'list the dates in the documents',
  papers: 'list the papers to prepare for an offer',
  scoring: 'say how offers are scored',
  risks: 'name the risks in the documents',
  triage: 'start a triage, which reads the documents of a tender and checks the company against its conditions, and say which tenders have one',
  company: 'show and update the facts of the company, after the person approves',
  profile: 'show and change what is searched for, after the person approves',
  feedback: 'take feedback that a tender is relevant or not',
  history: 'show the changes that were saved, and undo one',
  runs: 'say when the site was read and what the last run judged',
  reminders: 'say when a reminder comes before a deadline',
} as const;
export type Ability = keyof typeof ABILITIES;

/** The same words for every question to a model, so that no answer denies something that the agent can do. */
export const ABILITY_LIST = `The agent can do this for the person in this conversation: ${Object.values(ABILITIES).join('; ')}.`;
