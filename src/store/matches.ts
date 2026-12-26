import type Database from 'better-sqlite3';
import { profileVersion, type Profile } from '../profile.ts';
import { canBid, isBiddable } from '../tender/filter.ts';
import type { Decision } from '../tender/judgment.ts';
import { fingerprint, shownToEvaluate, shownToInvestigate } from '../tender/shown.ts';
import type { Tender } from '../tender/tender.ts';
import { FeedbackStore } from './feedback.ts';
import type { ReportedChange } from './runs.ts';
import { TenderStore, TENDER_COLUMNS } from './tenders.ts';

/** Null for a closer look that did not happen yet. */
export interface LastAsked {
  evaluatedAt: string;
  investigatedAt: string | null;
}

/** What a run decided about a tender for one profile. */
export interface SavedMatch extends Omit<Decision, 'publicationNumber' | 'seen'> {
  profileId: string;
  decidedAt: string;
  /** What the last report said, or what a rejection was based on. The tender can have changed since. */
  basedOn: Pick<Tender, 'status' | 'deadline'>;
  tender: Tender;
}

/** What earlier runs decided about tenders. `RunStore.completeRun` saves the decisions. */
export class MatchStore {
  readonly #db: Database.Database;
  readonly #tenders: TenderStore;
  readonly #feedback: FeedbackStore;

  constructor(db: Database.Database, tenders: TenderStore, feedback: FeedbackStore) {
    this.#db = db;
    this.#tenders = tenders;
    this.#feedback = feedback;
  }

  /**
   * Publication numbers that this profile must not judge again. A tender that was reported stays
   * decided, and `changedSinceReported` finds its changes. A rejection counts while the text of the
   * profile and what the model was shown are unchanged. For a resumed run, it also counts when a
   * later run made it, because that run used the newer text. A tender that the person called not
   * relevant is decided too.
   */
  decidedNumbers(profile: Profile, runId: string | null = null): Set<string> {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS number, decided_by AS decidedBy, seen,
           verdict <> 'reject' OR decided_at > coalesce((SELECT started_at FROM runs WHERE id = ?), '9') AS final
         FROM matches WHERE profile_id = ? AND (final OR profile_version = ?)`,
      )
      .all(runId, profile.id, profileVersion(profile)) as
      { number: string; decidedBy: Decision['decidedBy']; seen: string; final: number }[];
    const decided = rows.filter((r) => r.final || r.seen === this.#shownNow(r.number, r.decidedBy)).map((r) => r.number);
    const unwanted = [...this.#feedback.personOpinions(profile.id)].flatMap(([number, relevant]) => (relevant ? [] : [number]));
    return new Set([...decided, ...unwanted]);
  }

  /** What the model that decided would be shown today. */
  #shownNow(publicationNumber: string, decidedBy: Decision['decidedBy']): string | null {
    if (decidedBy === 'evaluate') {
      const tender = this.#tenders.getTender(publicationNumber);
      return tender && fingerprint(shownToEvaluate(tender));
    }
    const details = this.#tenders.getTenderDetails(publicationNumber);
    return details && fingerprint(shownToInvestigate(details));
  }

  /** When earlier runs asked a model about tenders that are still undecided, so that others get their turn. */
  lastAsked(profileId: string): Map<string, LastAsked> {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS number, evaluated_at AS evaluatedAt, investigated_at AS investigatedAt
         FROM undecided WHERE profile_id = ?`,
      )
      .all(profileId) as (LastAsked & { number: string })[];
    return new Map(rows.map(({ number, ...asked }) => [number, asked]));
  }

  /**
   * Tenders that were reported to this profile and have a new deadline, or opened or closed since,
   * also when the new deadline has already passed.
   * A tender that left the list after its deadline is not a change.
   *
   * The opinion of the person comes before the verdict: a tender they called relevant is followed also
   * when the model rejected it, and one they called not relevant is not.
   */
  changedSinceReported(profile: Profile, now: Date): ReportedChange[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS}, m.verdict, m.status AS statusBefore, m.deadline AS deadlineBefore
         FROM matches m JOIN tenders t USING (publication_number)
         WHERE m.profile_id = ?
         ORDER BY t.publication_number`,
      )
      .all(profile.id) as (Tender & { verdict: Decision['verdict']; statusBefore: Tender['status']; deadlineBefore: string | null })[];
    const opinions = this.#feedback.personOpinions(profile.id);
    return rows.flatMap(({ verdict, statusBefore, deadlineBefore, ...tender }) => {
      if (!(opinions.get(tender.publicationNumber) ?? verdict !== 'reject')) return [];
      const before = { status: statusBefore, deadline: deadlineBefore };
      const changed = canBid(tender, now)
        ? !isBiddable(before) || tender.deadline !== before.deadline
        : canBid(before, now);
      return changed ? [{ tender, before }] : [];
    });
  }

  /** The saved decisions of all profiles, or those about one tender. The best score comes first. */
  listMatches(publicationNumber: string | null = null): SavedMatch[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS}, m.profile_id AS profileId, m.verdict, m.score, m.confidence, m.reason,
           m.decided_by AS decidedBy, m.decided_at AS decidedAt, m.status AS statusBefore, m.deadline AS deadlineBefore
         FROM matches m JOIN tenders t USING (publication_number)
         WHERE @number IS NULL OR m.publication_number = @number
         ORDER BY m.score DESC, t.publication_number DESC, m.profile_id`,
      )
      .all({ number: publicationNumber }) as
      (Tender & Omit<SavedMatch, 'basedOn' | 'tender'> & { statusBefore: Tender['status']; deadlineBefore: string | null })[];
    return rows.map(({ profileId, verdict, score, confidence, reason, decidedBy, decidedAt, statusBefore, deadlineBefore, ...tender }) => ({
      profileId, verdict, score, confidence, reason, decidedBy, decidedAt,
      basedOn: { status: statusBefore, deadline: deadlineBefore },
      tender,
    }));
  }
}
