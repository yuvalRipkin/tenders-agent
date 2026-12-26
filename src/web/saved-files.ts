import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Company } from '../company.ts';
import type { Profile } from '../profile.ts';
import { TO_REPLAY, type SavedQuestion } from '../../web/src/data/saved-questions.ts';
import { toFacts } from '../../web/src/data/chat.ts';
import type { Company as FormCompany, Triage } from '../../web/src/data/types.ts';
import { demoDatabase, titlesOf } from './demo-store.ts';
import { factsOf } from './facts.ts';
import type { VisitorsDeps } from './visitors.ts';

/** Reads the files that the app shows, so that the conversation knows the same tenders and triages. */
export function savedForDemo(folder: string, company: Company, profile: Profile): Pick<VisitorsDeps, 'demo' | 'titles' | 'saved'> {
  const read = (name: string): unknown => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));
  const tenders = read('tenders.json');
  // The company of the form is the same one, in two languages.
  const example = read('company.json') as FormCompany;
  return {
    demo: demoDatabase(tenders, profile),
    titles: titlesOf(tenders),
    saved: { triages: read('triages.json') as Triage[], questions: read('questions.json') as SavedQuestion[], toReplay: TO_REPLAY, company: [factsOf(company), ...(['he', 'en'] as const).map((language) => toFacts(example, language))] },
  };
}
