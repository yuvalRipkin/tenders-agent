import { z } from 'zod';
import { parseIsraelDateTime } from '../israel-time.ts';
import type { Profile } from '../profile.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { BusinessTypeSchema, shownToSort } from '../tender/business-type.ts';
import type { Tender } from '../tender/tender.ts';

/** The part of `web/src/data/saved/tenders.json` that the conversation needs. */
const Hebrew = z.object({ he: z.string() });
const Title = z.object({ he: z.string(), en: z.string() });
const SavedTenders = z.object({
  readOn: z.iso.date(),
  tenders: z.array(z.object({
    id: z.string().regex(/^\d+$/),
    title: Title,
    types: z.array(BusinessTypeSchema),
    publisher: Hebrew,
    /** Israel time, such as 2027-01-05T16:00. */
    closesAt: z.string(),
    url: z.url({ protocol: /^https$/ }),
    judgment: z.union([
      z.object({ verdict: z.enum(['match', 'unclear', 'reject']), score: z.int(), reason: Hebrew }),
      z.object({ verdict: z.enum(['excluded', 'not-judged']) }),
    ]),
  })),
});

function deadlineOf(closesAt: string): string {
  const [day = '', time = ''] = closesAt.split('T');
  const deadline = parseIsraelDateTime(`${day.split('-').reverse().join('/')} ${time}`);
  if (!deadline) throw new Error(`Not a time in Israel: ${closesAt}`);
  return deadline;
}

/** What each tender is called in the app, by its number. */
export const titlesOf = (saved: unknown): Map<string, string[]> =>
  new Map(SavedTenders.parse(saved).tenders.map(({ id, title }) => [id, [title.he, title.en]]));

/**
 * The tenders that the web app shows, as a database that the conversation can read. Returned as bytes,
 * so that each visitor can get a copy of their own.
 */
export function demoDatabase(saved: unknown, profile: Profile): Buffer {
  const { readOn, tenders } = SavedTenders.parse(saved);
  // The site was read in the morning. Only the day was saved.
  const at = new Date(`${readOn}T06:00:00Z`);
  const db = openDatabase(':memory:');
  try {
    const store = new Store(db);
    const records = tenders.map(({ id, title, publisher, closesAt, url }): Tender => ({
      publicationNumber: id, title: title.he, publisher: publisher.he, url, deadline: deadlineOf(closesAt),
      status: 'open', statusText: 'פורסם', type: null, procedureNumber: null, publishedOn: null, updatedOn: null,
    }));
    const sync = store.tenders.startSync(at);
    store.tenders.saveList(records, true, at);
    store.tenders.finishSync(sync, {
      status: 'completed', error: null,
      metrics: { listed: records.length, complete: true, added: records.length, changed: 0, delisted: 0, pagesRead: 0, pagesFailed: 0, pagesLeft: 0, hiddenChanges: 0 },
    }, at);
    store.types.save(records.map((record, i) => ({ shown: shownToSort(record, null), types: tenders[i]?.types ?? [] })), at);
    const decisions = tenders.flatMap(({ id, judgment }) => ('score' in judgment
      ? [{ publicationNumber: id, verdict: judgment.verdict, score: judgment.score, confidence: 1, reason: judgment.reason.he, decidedBy: 'evaluate' as const, seen: '' }]
      : []));
    const judged = decisions.map(({ publicationNumber }) => publicationNumber);
    store.runs.startRun('saved', profile.id, at);
    store.runs.completeRun({
      runId: 'saved', profile, at, tenders: records, decisions, evaluated: judged, investigated: [], updates: [], report: null,
      metrics: { fetched: records.length, removed: {}, evaluated: judged.length, investigated: 0, matched: decisions.filter((d) => d.verdict === 'match').length, steps: 0, costUsd: 0 },
    });
    return db.serialize();
  } finally {
    db.close();
  }
}
