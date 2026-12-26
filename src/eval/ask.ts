// Gets the answers of the agent's own steps for the cases: the first look, the closer look and the whole
// flow. PAID: each function calls models. The document tools and the conversation are asked from `src/cli/`.
import { MemorySaver } from '@langchain/langgraph';
import { createHash } from 'node:crypto';
import { TendersAgent } from '../graph/run.ts';
import { matches, type Limits } from '../graph/state.ts';
import type { Logger } from '../log.ts';
import type { AgentModels } from '../models/agent-models.ts';
import { type AskModel, isRefused } from '../models/ask.ts';
import { askInBatches } from '../models/sorter.ts';
import type { Profile } from '../profile.ts';
import { copyDatabase, openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { shownToSort } from '../tender/business-type.ts';
import { filterTenders } from '../tender/filter.ts';
import type { Tender, TenderDetails } from '../tender/tender.ts';
import { loadArea } from './cases.ts';
import type { Answers, FlowAnswer, Judged } from './suite.ts';

type Shown = { publicationNumber: string; title: string; publisher: string; type: string | null };

/** A case holds what a model sees. The rest is set so that the code filter lets an open tender through. */
function asOpen(tender: Shown, now: Date): Tender {
  return {
    ...tender,
    status: 'open',
    statusText: '',
    procedureNumber: null,
    publishedOn: null,
    updatedOn: null,
    deadline: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
    url: `https://mr.gov.il/ilgstorefront/he/p/${tender.publicationNumber}`,
  };
}

export interface LookOptions {
  models: AgentModels;
  profile: Profile;
  /** Only these cases, for a small run. All of them when left out. */
  only?: ReadonlySet<string> | undefined;
}

/**
 * Where the answers go, one by one, so that a run that its budget stops keeps what it paid for. A case that
 * already has an answer here is not asked again.
 */
export interface Into<A> {
  answers: A;
}

/** The first look at every case, in batches as in a real run. Code removes excluded titles first. */
export async function answerFirstLook({ models, profile, only }: LookOptions, batch: number, { answers }: Into<Answers['first-look']>): Promise<void> {
  const cases = loadArea('first-look').flatMap(({ content }) => content).filter(({ id }) => (!only || only.has(id)) && !answers[id]);
  const now = new Date();
  // Several cases can be the same tender in other words. One request never holds a number twice.
  const rounds: (typeof cases)[] = [];
  for (const one of cases) {
    const round = rounds.find((r) => r.every((c) => c.tender.publicationNumber !== one.tender.publicationNumber));
    if (round) round.push(one);
    else rounds.push([one]);
  }
  for (const round of rounds) {
    const idOf = new Map(round.map((c) => [c.tender.publicationNumber, c.id]));
    const { kept } = filterTenders(round.map((c) => asOpen(c.tender, now)), { now, exclusions: profile.exclusions, decided: new Set() });
    const open = new Set(kept.map((t) => t.publicationNumber));
    for (const { id, tender } of round) if (!open.has(tender.publicationNumber)) answers[id] = { verdict: 'excluded', reason: '' };
    const queue: Tender[][] = [];
    for (let i = 0; i < kept.length; i += batch) queue.push(kept.slice(i, i + batch));
    for (let asked = queue.shift(); asked; asked = queue.shift()) {
      const set = (number: string, judged: Judged) => { answers[idOf.get(number)!] = judged; };
      let answer;
      try {
        answer = await models.evaluate(profile, asked);
      } catch (error) {
        if (!isRefused(error)) throw error;
        // As in a real run: a refused batch is asked one by one, and only the refused tender is left out.
        if (asked.length > 1) queue.unshift(...asked.map((t) => [t]));
        else set(asked[0]!.publicationNumber, { verdict: 'no_answer', reason: String(error) });
        continue;
      }
      for (const t of asked) set(t.publicationNumber, { verdict: 'no_answer', reason: answer.problem ?? '' });
      for (const judgment of answer.value) {
        if (!idOf.has(judgment.publicationNumber)) continue;
        const withheld = answer.problem?.includes(judgment.publicationNumber) ? { problem: answer.problem } : {};
        set(judgment.publicationNumber, { verdict: judgment.verdict, reason: judgment.reason, ...withheld });
      }
    }
  }
}

/** The closer look at every case, one by one, with the topics and the document list of its page. */
export async function answerCloserLook({ models, profile, only }: LookOptions, { answers }: Into<Answers['closer-look']>): Promise<void> {
  const cases = loadArea('closer-look').flatMap(({ content }) => content).filter(({ id }) => (!only || only.has(id)) && !answers[id]);
  const now = new Date();
  for (const { id, tender: { topics, documents, ...shown } } of cases) {
    const tender: TenderDetails = {
      ...asOpen(shown, now),
      submissionOpensAt: null,
      topics,
      documents: documents.map((d) => ({ ...d, publishedAt: null, url: '' })),
      problems: [],
    };
    try {
      const answer = await models.investigate(profile, tender);
      answers[id] = answer.value === null
        ? { verdict: 'no_answer', reason: answer.problem ?? '' }
        : { verdict: answer.value.verdict, reason: answer.value.reason, ...(answer.problem ? { problem: answer.problem } : {}) };
    } catch (error) {
      if (!isRefused(error)) throw error;
      answers[id] = { verdict: 'no_answer', reason: String(error) };
    }
  }
}

/** The types of business of every case, in batches as in a real sorting. */
export async function answerTypes({ ask, only }: { ask: AskModel; only: ReadonlySet<string> }, { answers }: Into<Answers['types']>): Promise<void> {
  const cases = loadArea('types').flatMap(({ content }) => content).filter(({ id }) => only.has(id) && !(id in answers));
  // A planted case is a tender of another case in other words, so it is asked in a request of its own.
  for (const planted of [false, true]) {
    const group = cases.filter(({ kind }) => (kind === 'planted_instruction') === planted);
    const idOf = new Map(group.map(({ id, tender }) => [tender.publicationNumber, id]));
    for await (const { tenders, value } of askInBatches(ask, group.map(({ tender }) => shownToSort(tender, tender.topics)))) {
      for (const { publicationNumber } of tenders) answers[idOf.get(publicationNumber)!] = value.get(publicationNumber) ?? null;
    }
  }
}

/** What the saved list knew of earlier runs. A copy without it is a first day. A table stands before the one that it points at. */
export const MEMORY_OF_RUNS = [
  'matches', 'undecided', 'feedback', 'report_answers', 'report_updates', 'run_events', 'sent_traces', 'runs',
  'profile_changes', 'chat_turns', 'reminders', 'reminder_batches', 'chosen_businesses',
];

export interface FlowOptions {
  models: AgentModels;
  profile: Profile;
  /** A saved database with a synced list. It is only read: the runs work on `copy`. */
  database: string;
  copy: string;
  limits: Partial<Limits>;
  log: Logger;
}

/**
 * Runs the whole agent twice on a copy of the saved list that remembers no earlier run, at the moment of its
 * last sync. The second run has to show nothing again.
 */
export async function answerFlow({ models, profile, database, copy, limits, log }: FlowOptions): Promise<FlowAnswer> {
  copyDatabase(database, copy);
  const db = openDatabase(copy);
  try {
    for (const table of MEMORY_OF_RUNS) db.prepare(`DELETE FROM ${table}`).run();
    const store = new Store(db);
    const sync = store.tenders.lastSync();
    if (!sync?.finishedAt) throw new Error(`${database} holds no finished sync`);
    // A tender that was open that morning stays open, whenever the eval runs.
    const now = () => new Date(sync.finishedAt!);
    const agent = new TendersAgent({ store, models, checkpointer: new MemorySaver(), limits, now, log });
    const startedAt = performance.now();
    const first = await agent.start(profile);
    const second = await agent.start(profile);
    return {
      reported: first.reported,
      matches: matches(first).map((d) => d.publicationNumber).filter((n) => first.reported.includes(n)),
      asked: [...new Set([...first.evaluated, ...first.investigated])],
      repeated: second.reported.filter((n) => first.reported.includes(n)),
      costUsd: first.costUsd + second.costUsd,
      seconds: (performance.now() - startedAt) / 1000,
    };
  } finally {
    db.close();
  }
}

/** Identifies what was asked, so that two results are compared only when they asked the same. */
export function fingerprintOf(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}
