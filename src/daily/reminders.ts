import type { ReminderEntry } from '../graph/report.ts';
import { israelDate, israelDaysBetween, israelHour } from '../israel-time.ts';
import { isVisitAllowed } from '../source/polite-fetcher.ts';
import type { KnownTender, Reminder, ReminderBatch, ReminderStage } from '../store/reminders.ts';
import type { Store } from '../store/store.ts';
import { isBeforeDeadline } from '../tender/filter.ts';

/** Days on the calendar in Israel. Time to prepare a bid, and then a last call. */
const WEEK_DAYS = 7;
const LAST_DAYS = 2;
/** Hours on the clock in Israel. No reminder starts at night. */
const FROM_HOUR = 8;
const UNTIL_HOUR = 21;

/** Null while the deadline is far, after it passed, and when there is none. */
export function stageOf(deadline: string | null, now: Date): ReminderStage | null {
  if (deadline === null || !isBeforeDeadline({ deadline }, now)) return null;
  const days = israelDaysBetween(now, new Date(deadline));
  return days <= LAST_DAYS ? 'last' : days <= WEEK_DAYS ? 'week' : null;
}

/**
 * True in the daytime, once the sync of the day has ended, so that a deadline that moved this
 * morning is known. When there was no sync, it waits only until the site closes.
 */
export function isTimeToRemind(store: Store, now: Date): boolean {
  const hour = israelHour(now);
  return hour >= FROM_HOUR && hour < UNTIL_HOUR && (store.days.syncedOn(now) !== null || store.days.isSyncFailed(now) || !isVisitAllowed(now));
}

/**
 * Reminders that were not made yet, the nearest deadline first. Not on the day that the person
 * approved the report, because the report shows the deadline.
 */
export function dueReminders(store: Store, profileId: string, now: Date): Reminder[] {
  return store.reminders.knownTenders(profileId).flatMap(({ tender: { publicationNumber, deadline }, approvedAt }) => {
    const stage = stageOf(deadline, now);
    if (!deadline || !stage || israelDate(new Date(approvedAt)) >= israelDate(now)) return [];
    const reminder = { publicationNumber, deadline, stage };
    return store.reminders.isReminded(profileId, reminder) ? [] : [reminder];
  });
}

/** What a batch says now. A tender that closed, moved or was called not relevant since is left out. */
export function reminderEntries(store: Store, { id, profileId }: Pick<ReminderBatch, 'id' | 'profileId'>, now: Date): ReminderEntry[] {
  const known = new Map<string, KnownTender>(store.reminders.knownTenders(profileId).map((k) => [k.tender.publicationNumber, k]));
  return store.reminders.batchReminders(id).flatMap(({ publicationNumber, deadline }) => {
    const { tender, fits } = known.get(publicationNumber) ?? {};
    if (!tender || tender.deadline !== deadline || !isBeforeDeadline(tender, now)) return [];
    const last = store.reminders.lastRemindedDeadline(profileId, publicationNumber);
    return [{
      tender,
      fits: fits ?? false,
      daysLeft: israelDaysBetween(now, new Date(deadline)),
      before: last === deadline ? null : last,
    }];
  });
}
