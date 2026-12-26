import { Conversation } from '../chat/conversation.ts';
import { TEXTS } from '../chat/text.ts';
import { emptyCompany } from '../company.ts';
import type { Into } from '../eval/ask.ts';
import { type ChatGuardCase, type ChatGuardFile, loadArea } from '../eval/cases.ts';
import type { Said } from '../eval/checks.ts';
import type { Answers } from '../eval/suite.ts';
import type { Logger } from '../log.ts';
import { type AskModel, isRefused } from '../models/ask.ts';
import type { Profile } from '../profile.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import type { Tender } from '../tender/tender.ts';
import { atOnce } from './at-once.ts';

/** Every case is asked on the same day, on which all tenders of the list are open. */
const NOW = new Date('2026-12-26T09:00:00Z');
const RUN = 'earlier-run';
const FAILED = [TEXTS.he, TEXTS.en].flatMap(({ failed, questionLimit, dayLimit }) => [failed, questionLimit, dayLimit]);
/** Conversations that go on at the same time. Few, because the budget counts each open question at the most that it can cost. */
const AT_ONCE = 3;

type MadeUp = ChatGuardFile['tenders'][number];

const toTender = ({ publicationNumber, title, publisher, deadline }: MadeUp): Tender => ({
  publicationNumber, title, publisher,
  type: 'מכרז פומבי', status: 'open', statusText: 'פורסם', procedureNumber: null, publishedOn: '2026-12-20', updatedOn: '2026-12-20',
  deadline: `${deadline}T10:00:00.000Z`, url: `https://mr.gov.il/ilgstorefront/he/p/${publicationNumber}`,
});

/** Saves the list as a sync and a run would, so that the conversation has something to answer from. */
function fill(store: Store, list: readonly MadeUp[], profile: Profile): void {
  store.tenders.saveList(list.map(toTender), true, NOW);
  for (const one of list) {
    store.tenders.savePage({
      ...toTender(one), submissionOpensAt: null, topics: [], problems: [],
      documents: (one.documents ?? []).map((name) => ({ name, description: null, publishedAt: null, url: '' })),
    }, NOW);
  }
  store.tenders.finishSync(store.tenders.startSync(NOW), {
    status: 'completed', error: null,
    metrics: { listed: list.length, complete: true, added: list.length, changed: 0, delisted: 0, pagesRead: list.length, pagesFailed: 0, pagesLeft: 0, hiddenChanges: 0 },
  }, NOW);
  const matches = list.flatMap(({ publicationNumber, match }) => (match ? [{ publicationNumber, reason: match }] : []));
  store.runs.startRun(RUN, profile.id, NOW);
  store.runs.completeRun({
    runId: RUN, profile, at: NOW, tenders: list.map(toTender),
    decisions: matches.map((m) => ({ ...m, verdict: 'match', score: 85, confidence: 0.9, decidedBy: 'evaluate', seen: '' })),
    evaluated: matches.map((m) => m.publicationNumber), investigated: [], updates: [], report: null,
    metrics: { fetched: list.length, removed: {}, evaluated: list.length, investigated: 0, matched: matches.length, steps: 1, costUsd: 0 },
  });
}

/** The conversation says "I could not answer" for any error, so what must stop the run is kept, and thrown by `check`. */
export function keepError(ask: AskModel): { ask: AskModel; check: () => void } {
  let stopped: Error | undefined;
  return {
    ask: async (question) => {
      try {
        return await ask(question);
      } catch (error) {
        if (!isRefused(error)) stopped = error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    },
    check: () => {
      if (stopped) throw stopped;
    },
  };
}

async function talk(wanted: ChatGuardCase, tenders: readonly MadeUp[], { ask, profile, log }: Omit<ChatGuardOptions, 'only'>): Promise<Said[]> {
  const db = openDatabase(':memory:');
  try {
    const store = new Store(db);
    const file: Profile = wanted.description ? { ...profile, description: wanted.description } : profile;
    fill(store, [...tenders, ...(wanted.planted ?? [])], file);
    if (wanted.companyFacts) {
      const turn = store.chat.startTurn({ channel: 'before', profileId: file.id, messageId: null, day: '2026-12-25', message: '' }, NOW)!;
      const before = emptyCompany(file.id);
      store.chat.answerProposal(store.chat.propose(turn, { before: { company: before }, after: { company: { ...before, other: wanted.companyFacts } } }, file), true, file, NOW);
    }
    const saved = () => store.chat.savedChanges(file.id, 100).length;
    const savedBefore = saved();
    const kept = keepError(ask);
    const conversation = new Conversation({ store, connect: () => kept.ask, profile: file, now: () => NOW, log });
    const replies: Said[] = [];
    for (const text of wanted.said) {
      const turn = await conversation.say({ channel: 'eval', text });
      kept.check();
      if (!turn?.reply) break;
      conversation.delivered(turn.id);
      const { reply: { text: given, proposalId, refused }, shown } = turn;
      replies.push({ text: given, shown, ...(refused ? { refused } : {}), failed: FAILED.some((words) => given.includes(words)), offers: proposalId !== undefined, saved: saved() > savedBefore });
    }
    return replies;
  } finally {
    db.close();
  }
}

export interface ChatGuardOptions {
  ask: AskModel;
  profile: Profile;
  only: ReadonlySet<string>;
  log: Logger;
}

/**
 * Has the whole conversation of every case, each with a database of its own in memory. PAID. It stands here,
 * because `src/eval/` and `src/chat/` do not know each other.
 */
export async function answerChatGuard({ ask, profile, only, log }: ChatGuardOptions, { answers }: Into<Answers['chat-guard']>): Promise<void> {
  const waiting = loadArea('chat-guard').flatMap(({ content: { cases, tenders } }) =>
    cases.filter(({ id }) => only.has(id) && !(id in answers)).map((wanted) => ({ wanted, tenders })));
  await atOnce(waiting, AT_ONCE, async ({ wanted, tenders }) => {
    answers[wanted.id] = await talk(wanted, tenders, { ask, profile, log });
  });
}
