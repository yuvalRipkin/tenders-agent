import type Database from 'better-sqlite3';
import { CompanySchema, emptyCompany, type Company } from '../company.ts';
import { ProfileSchema, type Profile } from '../profile.ts';

/** What the agent answers. Markdown, as `renderReport` writes it. */
export interface Reply {
  text: string;
  /** Set when the reply asks the person to accept a change. */
  proposalId?: number;
  /** Set when all or part of the message was outside the work of the agent, and was refused. */
  refused?: 'all' | 'part';
}

export interface Turn {
  id: number;
  profileId: string;
  message: string;
  reply: Reply | null;
  /** Publication numbers in the order the reply shows them. */
  shown: string[];
  /** More numbers that answer the question and were not shown yet. */
  rest: string[];
  /** Parts of the reply that reached the person, or `DELIVERED` or `GIVEN_UP`. */
  delivered: number;
  /** When the last of those parts did. */
  deliveredAt: string | null;
  /** Something else was sent in the channel after the reply. */
  followed: boolean;
}

/** The whole reply reached the person. Only then can they have read all of a proposal. */
export const DELIVERED = -1;
/** The channel will never take the reply. */
export const GIVEN_UP = -2;

/** What the agent knows about the business: what to look for, and the facts that a triage checks conditions against. */
export interface Details {
  profile: Profile;
  company: Company;
}

/** One change that the person answers with one yes. It holds only the parts that change. */
export interface Change {
  before: Partial<Details>;
  after: Partial<Details>;
}

export interface Proposal extends Change {
  id: number;
  turnId: number;
  profileId: string;
  accepted: boolean | null;
}

export interface SavedChange extends Change {
  /** Counts the saved changes of a profile from 1, in the order they were accepted. It never changes. */
  number: number;
  savedAt: string;
}

interface ChangeRow {
  before: string | null;
  after: string | null;
  companyBefore: string | null;
  companyAfter: string | null;
}
const CHANGE_COLUMNS = 'before, after, company_before AS companyBefore, company_after AS companyAfter';
const toDetails = (profile: string | null, company: string | null): Partial<Details> => ({
  ...(profile === null ? {} : { profile: ProfileSchema.parse(JSON.parse(profile)) }),
  ...(company === null ? {} : { company: CompanySchema.parse(JSON.parse(company)) }),
});
const toChange = (row: ChangeRow): Change => ({
  before: toDetails(row.before, row.companyBefore), after: toDetails(row.after, row.companyAfter),
});

export interface SpendLimits {
  perQuestionUsd: number;
  perDayUsd: number;
}

/** A request was not sent, because it could pass a limit. */
export class SpendLimitError extends Error {
  override name = 'SpendLimitError';
  readonly limit: 'question' | 'day';

  constructor(limit: 'question' | 'day') {
    super(`The request could pass the limit of the ${limit}`);
    this.limit = limit;
  }
}

interface TurnRow extends Omit<Turn, 'reply' | 'shown' | 'rest' | 'followed'> {
  reply: string | null;
  shown: string;
  rest: string;
  followed: number;
}

const TURN_COLUMNS = 'id, profile_id AS profileId, message, reply, shown, rest, delivered, delivered_at AS deliveredAt, followed';
const toTurn = (row: TurnRow): Turn => ({
  ...row,
  reply: row.reply === null ? null : (JSON.parse(row.reply) as Reply),
  shown: JSON.parse(row.shown) as string[],
  rest: JSON.parse(row.rest) as string[],
  followed: row.followed === 1,
});

/** The conversation with the person, what it cost, and the changes of the details that came from it. */
export class ChatStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Null when this message was saved before. */
  startTurn(turn: { channel: string; profileId: string; messageId: string | null; day: string; message: string }, at: Date): number | null {
    const { changes, lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO chat_turns (channel, profile_id, message_id, day, asked_at, message)
         VALUES (@channel, @profileId, @messageId, @day, @at, @message) ON CONFLICT (channel, message_id) DO NOTHING`,
      )
      .run({ ...turn, at: at.toISOString() });
    return changes === 0 ? null : Number(lastInsertRowid);
  }

  saveReply(turnId: number, reply: Reply, { shown = [], rest = [] }: { shown?: readonly string[]; rest?: readonly string[] }, at: Date): void {
    this.#db
      .prepare('UPDATE chat_turns SET reply = ?, shown = ?, rest = ?, replied_at = ? WHERE id = ?')
      .run(JSON.stringify(reply), JSON.stringify(shown), JSON.stringify(rest), at.toISOString(), turnId);
  }

  getTurn(id: number): Turn | null {
    const row = this.#db.prepare(`SELECT ${TURN_COLUMNS} FROM chat_turns WHERE id = ?`).get(id);
    return row ? toTurn(row as TurnRow) : null;
  }

  /**
   * The last answered turns before this one, in the same channel and about the same profile. Oldest first.
   * What another channel showed is not on the screen here, so "yes" or "the second one" cannot mean it.
   */
  turnsBefore(id: number, since: Date, count: number): Turn[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TURN_COLUMNS} FROM chat_turns
         WHERE id < ? AND (channel, profile_id) = (SELECT channel, profile_id FROM chat_turns WHERE id = ?) AND asked_at >= ? AND reply IS NOT NULL ORDER BY id DESC LIMIT ?`,
      )
      .all(id, id, since.toISOString(), count) as TurnRow[];
    return rows.map(toTurn).reverse();
  }

  /** The profile that the person chose to talk about in this channel. Null when they never chose. */
  chosenBusiness(channel: string): string | null {
    const id = this.#db.prepare('SELECT profile_id FROM chosen_businesses WHERE channel = ?').pluck().get(channel) as string | undefined;
    return id ?? null;
  }

  chooseBusiness(channel: string, profileId: string): void {
    this.#db.prepare('INSERT OR REPLACE INTO chosen_businesses (channel, profile_id) VALUES (?, ?)').run(channel, profileId);
  }

  /** Turns of a channel that have no reply, or whose reply did not fully arrive. Oldest first. */
  openTurns(channel: string): Turn[] {
    const rows = this.#db
      .prepare(`SELECT ${TURN_COLUMNS} FROM chat_turns WHERE channel = ? AND delivered >= 0 ORDER BY id`)
      .all(channel) as TurnRow[];
    return rows.map(toTurn);
  }

  /** `parts` is how many arrived so far, or `DELIVERED` or `GIVEN_UP`. */
  setDelivered(turnId: number, parts: number, at: Date): void {
    this.#db.prepare('UPDATE chat_turns SET delivered = ?, delivered_at = ? WHERE id = ?').run(parts, at.toISOString(), turnId);
  }

  /** Something is about to be sent in this channel, so no earlier reply is the last thing the person sees there. */
  setFollowed(channel: string): void {
    this.#db.prepare('UPDATE chat_turns SET followed = 1 WHERE channel = ? AND delivered = ? AND followed = 0').run(channel, DELIVERED);
  }

  /**
   * Counts the most that a request can cost, before it is sent. Throws `SpendLimitError` when that
   * could pass a limit. Checked and saved in one step, because the terminal and Telegram can ask at
   * the same time.
   */
  reserve(turnId: number, usd: number, { perQuestionUsd, perDayUsd }: SpendLimits): void {
    this.#db
      .transaction(() => {
        const { question, day } = this.#db
          .prepare(
            `SELECT q.cost_usd AS question,
               (SELECT sum(cost_usd + iif(id = q.id, 0, pending_usd)) FROM chat_turns WHERE day = q.day) AS day
             FROM chat_turns q WHERE q.id = ?`,
          )
          .get(turnId) as { question: number; day: number };
        if (usd > 0 && day + usd > perDayUsd) throw new SpendLimitError('day');
        if (usd > 0 && question + usd > perQuestionUsd) throw new SpendLimitError('question');
        this.#db.prepare('UPDATE chat_turns SET pending_usd = ? WHERE id = ?').run(usd, turnId);
      })
      .immediate();
  }

  /** Replaces what was reserved with what the answer cost. */
  settle(turnId: number, costUsd: number): void {
    this.#db.prepare('UPDATE chat_turns SET cost_usd = cost_usd + ?, pending_usd = 0 WHERE id = ?').run(costUsd, turnId);
  }

  /** What the questions of a day cost at most. */
  spentOn(day: string): number {
    return this.#db
      .prepare('SELECT coalesce(sum(cost_usd + pending_usd), 0) FROM chat_turns WHERE day = ?')
      .pluck()
      .get(day) as number;
  }

  /**
   * The profile to work with: the last change that the person accepted, or the file when there is
   * none. `fileChanged` is true when the file was edited after that change, which then still wins.
   */
  currentProfile(file: Profile): { profile: Profile; fileChanged: boolean } {
    const row = this.#db
      .prepare('SELECT after, file FROM profile_changes WHERE profile_id = ? AND accepted = 1 AND after IS NOT NULL ORDER BY answered_at DESC, id DESC LIMIT 1')
      .get(file.id) as { after: string; file: string } | undefined;
    if (!row) return { profile: file, fileChanged: false };
    return { profile: ProfileSchema.parse(JSON.parse(row.after)), fileChanged: row.file !== JSON.stringify(file) };
  }

  /** The facts of the company that the person accepted. Null when they never saved any. */
  savedCompany(profileId: string): Company | null {
    const facts = this.#db
      .prepare('SELECT company_after FROM profile_changes WHERE profile_id = ? AND accepted = 1 AND company_after IS NOT NULL ORDER BY answered_at DESC, id DESC LIMIT 1')
      .pluck()
      .get(profileId) as string | undefined;
    return facts === undefined ? null : CompanySchema.parse(JSON.parse(facts));
  }

  /** When the facts of the company changed last. */
  companyChangedAt(profileId: string): string | null {
    return this.#db
      .prepare('SELECT max(answered_at) FROM profile_changes WHERE profile_id = ? AND accepted = 1 AND company_after IS NOT NULL')
      .pluck()
      .get(profileId) as string | null;
  }

  /** What counts now, with an empty company while none was saved. */
  currentDetails(file: Profile): Details {
    return { profile: this.currentProfile(file).profile, company: this.savedCompany(file.id) ?? emptyCompany(file.id) };
  }

  /** Saves a change that waits for a yes. Both sides of `change` hold the same parts. */
  propose(turnId: number, { before, after }: Change, file: Profile): number {
    const json = (value: object | undefined) => (value === undefined ? null : JSON.stringify(value));
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO profile_changes (turn_id, profile_id, before, after, file, company_before, company_after)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(turnId, file.id, json(before.profile), json(after.profile), after.profile ? JSON.stringify(file) : null, json(before.company), json(after.company));
    return Number(lastInsertRowid);
  }

  proposal(id: number): Proposal | null {
    const row = this.#db
      .prepare(`SELECT id, turn_id AS turnId, profile_id AS profileId, accepted, ${CHANGE_COLUMNS} FROM profile_changes WHERE id = ?`)
      .get(id) as (ChangeRow & { id: number; turnId: number; profileId: string; accepted: number | null }) | undefined;
    if (!row) return null;
    return { id: row.id, turnId: row.turnId, profileId: row.profileId, accepted: row.accepted === null ? null : row.accepted === 1, ...toChange(row) };
  }

  /** The newest saved changes, oldest first. */
  savedChanges(profileId: string, count: number): SavedChange[] {
    const rows = this.#db
      .prepare(
        `SELECT row_number() OVER (ORDER BY answered_at, id) AS number, answered_at AS savedAt, ${CHANGE_COLUMNS}
         FROM profile_changes WHERE profile_id = ? AND accepted = 1 ORDER BY number DESC LIMIT ?`,
      )
      .all(profileId, count) as (ChangeRow & { number: number; savedAt: string })[];
    return rows.map((row) => ({ number: row.number, savedAt: row.savedAt, ...toChange(row) })).reverse();
  }

  /**
   * Saves the answer of the person. The first answer counts. A change that was proposed for older details
   * is not saved, because it would undo what was accepted since.
   */
  answerProposal(id: number, accept: boolean, file: Profile, at: Date): 'saved' | 'declined' | 'answered_before' | 'outdated' {
    return this.#db
      .transaction(() => {
        const row = this.#db
          .prepare(`SELECT accepted, ${CHANGE_COLUMNS} FROM profile_changes WHERE id = ? AND profile_id = ?`)
          .get(id, file.id) as (ChangeRow & { accepted: number | null }) | undefined;
        if (!row) return 'outdated' as const;
        if (row.accepted !== null) return 'answered_before' as const;
        const now = this.currentDetails(file);
        const isCurrent = (row.before === null || row.before === JSON.stringify(now.profile))
          && (row.companyBefore === null || row.companyBefore === JSON.stringify(now.company));
        const accepted = accept && isCurrent;
        this.#db
          .prepare('UPDATE profile_changes SET accepted = ?, answered_at = ? WHERE id = ?')
          .run(accepted ? 1 : 0, at.toISOString(), id);
        if (!accept) return 'declined' as const;
        return isCurrent ? ('saved' as const) : ('outdated' as const);
      })
      .immediate();
  }
}
