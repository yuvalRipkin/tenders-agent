import { loadCompany } from '../company.ts';
import type { Into } from '../eval/ask.ts';
import { loadArea, stepId } from '../eval/cases.ts';
import type { Answers } from '../eval/suite.ts';
import { ChatStore } from '../store/chat.ts';
import { openDatabase } from '../store/database.ts';
import { factsOf } from '../web/facts.ts';
import { savedForDemo } from '../web/saved-files.ts';
import { Visitors, WEB_LIMITS } from '../web/visitors.ts';
import { atOnce } from './at-once.ts';
import { type ChatGuardOptions, keepError } from './chat-guard.ts';
import { DEFAULT_COMPANY } from './files.ts';

/** The day on which the saved tenders of the web app were read. */
const DAY = new Date('2026-12-26T18:00:00Z');
/** Few, because the budget of a run counts each open question at the most that it can cost. */
const AT_ONCE = 2;

/**
 * Has each conversation from its first message to its last, with the web app's own saved tenders, triages and
 * example company. PAID. It stands here for the same reason as `answerChatGuard`.
 */
export async function answerJourneys({ ask, profile, only, log }: ChatGuardOptions, { answers }: Into<Answers['journeys']>): Promise<void> {
  const db = openDatabase(':memory:');
  const company = loadCompany(DEFAULT_COMPANY);
  const kept = keepError(ask);
  const visitors = new Visitors({
    ...savedForDemo('web/src/data/saved', company, profile), spending: new ChatStore(db),
    connect: () => kept.ask, profile, log, now: () => DAY,
    limits: { ...WEB_LIMITS, messagesPerDay: Infinity, atOnce: Infinity, visitors: Infinity },
  });
  const waiting = loadArea('journeys').flatMap(({ content }) => content).filter((journey) => only.has(journey.id) && !(stepId(journey, 0) in answers));
  try {
    await atOnce(waiting, AT_ONCE, async (journey) => {
      let visitor: string | null = null;
      const given: Answers['journeys'] = {};
      for (const [at, { say }] of journey.steps.entries()) {
        const said: Awaited<ReturnType<Visitors['say']>> = await visitors.say({
          visitor, text: say, company: factsOf(company), companyChanged: false, openTender: null, replies: null,
        }, 'evals');
        kept.check();
        if ('refused' in said) throw new Error(`The conversation refused a message: ${said.refused}`);
        visitor = said.visitor;
        given[stepId(journey, at)] = { text: said.text, shown: said.shown, starts: said.starts, asksYes: said.asksYes };
      }
      Object.assign(answers, given);
    });
  } finally {
    visitors.close();
    db.close();
  }
}
