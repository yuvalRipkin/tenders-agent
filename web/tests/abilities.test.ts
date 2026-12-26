// The product rule in PRODUCT.md: what a person can see or do on a page, the agent can do in the conversation.
// A new page, a new door to the data or a new part of a triage fails the type check here until someone says
// which ability of the agent covers it, or why there is none.
import { expect, it } from 'vitest';
import { ABILITIES, type Ability } from '../../src/chat/abilities.ts';
import type { TenderSource } from '../src/data/source.ts';
import type { Triage } from '../src/data/types.ts';
import type { Page } from '../src/route.ts';

type Covered = Ability[] | { none: string };

const PAGES: Record<Page, Covered> = {
  tenders: ['search', 'fit', 'compare', 'feedback'],
  triage: ['triage', 'conditions', 'dates', 'papers', 'scoring', 'risks'],
  company: ['company', 'history'],
  agent: ['search', 'profile', 'reminders'],
  'how-it-works': { none: 'It explains two old runs. The agent tells about its own last run (runs).' },
};
const DATA: Record<keyof TenderSource, Covered> = {
  tenders: ['search', 'fit'], triages: ['triage', 'conditions'], canTriage: ['triage'], read: ['triage'], judge: ['triage'], company: ['company'],
  chat: { none: 'It is the conversation.' }, questions: { none: 'Saved answers for a host without the agent.' },
  ask: { none: 'Saved answers for a host without the agent.' }, runs: { none: 'The replay of the page how-it-works.' },
};
const TRIAGE: Record<Exclude<keyof Triage, 'tenderId' | 'verdict'>, Ability> = {
  conditions: 'conditions', dates: 'dates', papers: 'papers', scoring: 'scoring', risks: 'risks',
};

it('has an ability of the agent behind everything on the pages', () => {
  const named = [...Object.values(PAGES), ...Object.values(DATA), ...Object.values(TRIAGE).map((one) => [one])].flatMap((one) => ('none' in one ? [] : one));
  expect(named.filter((one) => !(one in ABILITIES))).toEqual([]);
});
