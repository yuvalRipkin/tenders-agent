import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { Conversation, type ConversationDeps } from '../chat/conversation.ts';
import { renderFreshness } from '../chat/text.ts';
import { CompanySchema, type Company } from '../company.ts';
import { israelDate } from '../israel-time.ts';
import { applyEdits, type CompanyEdits } from '../models/company-edits.ts';
import { ChatStore, DELIVERED, type SpendLimits } from '../store/chat.ts';
import { Store } from '../store/store.ts';
import { outsideText } from '../text.ts';
import { DemoTriages, type SavedForDemo } from './demo-triages.ts';
import { factsOf, type Facts } from './facts.ts';

export interface VisitorLimits {
  /** Of all visitors together, in dollars. A request that could pass a limit is not sent. */
  spend: SpendLimits;
  messagesPerDay: number;
  /** Messages that are answered at the same moment. */
  atOnce: number;
  /** Conversations in memory. */
  visitors: number;
  idleMs: number;
}

/** Fixed here, and not a setting, so that a change is reviewed. */
export const WEB_LIMITS: VisitorLimits = {
  spend: { perQuestionUsd: 0.05, perDayUsd: 0.1 },
  messagesPerDay: 20,
  atOnce: 4,
  visitors: 100,
  idleMs: 30 * 60_000,
};

export interface VisitorsDeps extends Pick<ConversationDeps, 'connect' | 'profile' | 'now' | 'log'> {
  /** The database that every visitor starts with. See `demoDatabase`. */
  demo: Buffer;
  saved: SavedForDemo;
  /** The titles of each tender in the languages of the app, by its number. */
  titles: ReadonlyMap<string, readonly string[]>;
  /** Where the spending of all visitors is written, so that a restart does not start the day again. */
  spending: ChatStore;
  limits?: VisitorLimits;
}

/** `ended`: the conversation was deleted. `company`: the facts are too long, or not possible, such as a year to come. */
export type Refusal = 'too_many_messages' | 'busy' | 'ended' | 'company';
export interface Said {
  visitor: string;
  /** Markdown. */
  text: string;
  shown: string[];
  /** The reply proposes a change, and waits for a yes or a no. */
  asksYes: boolean;
  /** The person asked to run a triage of this tender. The app shows it, with its questions. */
  starts: string | null;
  /** The facts of the company after this message. */
  company: Facts;
}

export interface Message {
  /** What an earlier answer returned. Null starts a new conversation. */
  visitor: string | null;
  text: string;
  /** What the app shows about the company. A new conversation starts with it. */
  company: Facts;
  /** The person changed the company in the form since the last answer. Otherwise the conversation knows better. */
  companyChanged: boolean;
  /** The tender whose page the person came from. */
  openTender: string | null;
  /** The answers to the questions of the triage that the app replays, once it is done. */
  replies: Record<string, 'yes' | 'no' | 'unknown'> | null;
}

interface Visitor {
  db: Database.Database;
  store: Store;
  conversation: Conversation;
  triages: DemoTriages;
  lastSeen: number;
  isBusy: boolean;
}

const CHANNEL = 'web';

/** An IPv6 network belongs to one home, which can use any address in it. */
export const networkOf = (address: string) => {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!plain.includes(':')) return plain;
  const [start = '', end] = plain.split('::');
  const parts = start.split(':').filter(Boolean);
  const after = end?.split(':').filter(Boolean) ?? [];
  const whole = end === undefined ? parts : [...parts, ...Array<string>(Math.max(0, 8 - parts.length - after.length)).fill('0'), ...after];
  return whole.slice(0, 4).map((part) => part.toLowerCase().replace(/^0+(?=.)/, '')).join(':');
};

/** Starts with facts that count, although nobody told them in the conversation, so they are no change to undo. */
class VisitorChat extends ChatStore {
  readonly #start: Company;

  constructor(db: Database.Database, start: Company) {
    super(db);
    this.#start = start;
  }

  override savedCompany(profileId: string): Company {
    return super.savedCompany(profileId) ?? this.#start;
  }
}

const NO_EDITS: CompanyEdits = { founded_year: null, turnover: [], staff: [], certificates: [], projects: [], other: [] };

const MAX_FACT = 300;

/**
 * Facts from a browser get the same treatment as words that a person writes in the conversation: no text that
 * nobody can see, no addresses, and a limit on the length. Null when they are not possible, by the rules of the
 * conversation, which would otherwise refuse every later change.
 */
function cleanFacts(company: Company, thisYear: number): Company | null {
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return outsideText(value, MAX_FACT);
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, clean(one)]));
    return value;
  };
  // Parsed, so that the parts are in the order of the schema. The conversation compares facts as text.
  const { data } = CompanySchema.safeParse(clean(company));
  return data ? applyEdits(data, NO_EDITS, thisYear).company : null;
}

/** An answer without tenders does not need the time when they were read. The footer of the app says it too. */
function withoutFreshness(text: string, store: Store): string {
  const sync = store.tenders.lastSync();
  const line = sync && (['he', 'en'] as const).map((language) => `\n\n${renderFreshness(sync, language)}`).find((one) => text.endsWith(one));
  return line ? text.slice(0, -line.length) : text;
}

/**
 * A conversation for each visitor of the web app. Each has a copy of the demo database in memory, so
 * nothing that one visitor says can reach another, and it is gone when they leave.
 */
export class Visitors {
  readonly #deps: VisitorsDeps;
  readonly #limits: VisitorLimits;
  readonly #visitors = new Map<string, Visitor>();
  #counts = { day: '', messages: new Map<string, number>() };

  constructor(deps: VisitorsDeps) {
    this.#deps = deps;
    this.#limits = deps.limits ?? WEB_LIMITS;
  }

  async say({ visitor: id, text, company, companyChanged, openTender, replies }: Message, address: string): Promise<Said | { refused: Refusal }> {
    this.forgetIdle();
    const known = id === null ? undefined : this.#visitors.get(id);
    // The person still sees the old messages, so a new conversation must not pass for the same one.
    if (id !== null && !known) return { refused: 'ended' };
    // What the browser says about a known conversation counts only when the form was saved.
    const facts = known && !companyChanged ? null : cleanFacts({ ...company, id: this.#deps.profile.id }, Number(israelDate(this.#deps.now()).slice(0, 4)));
    if (!facts && (!known || companyChanged)) return { refused: 'company' };
    const isFull = [...this.#visitors.values()].filter((one) => one.isBusy).length >= this.#limits.atOnce;
    if (known?.isBusy || isFull) return { refused: 'busy' };
    if (!this.#count(address)) return { refused: 'too_many_messages' };
    const visitorId = known && id !== null ? id : randomUUID();
    const visitor = known ?? this.#open(visitorId, facts!);
    visitor.isBusy = true;
    try {
      if (facts && companyChanged) this.#saveFacts(visitor.store, facts);
      visitor.triages.answered(replies);
      const turn = await visitor.conversation.say({ channel: CHANNEL, text, openTender });
      if (!turn?.reply) throw new Error('A message was not answered');
      visitor.conversation.delivered(turn.id);
      return {
        visitor: visitorId, text: turn.shown.length > 0 ? turn.reply.text : withoutFreshness(turn.reply.text, visitor.store), shown: turn.shown, asksYes: turn.reply.proposalId !== undefined,
        starts: visitor.triages.takeStarted(),
        company: factsOf(visitor.store.chat.currentDetails(this.#deps.profile).company),
      };
    } finally {
      visitor.isBusy = false;
      visitor.lastSeen = this.#deps.now().getTime();
    }
  }

  /** The person saved them in the form, so they count without another yes. */
  #saveFacts({ chat }: Store, facts: Company): void {
    const { profile, now } = this.#deps;
    const at = now();
    const { company: before } = chat.currentDetails(profile);
    if (JSON.stringify(before) === JSON.stringify(facts)) return;
    const turn = chat.startTurn({ channel: 'form', profileId: profile.id, messageId: null, day: israelDate(at), message: '' }, at);
    if (turn === null) throw new Error('The company facts could not be saved');
    const change = chat.propose(turn, { before: { company: before }, after: { company: facts } }, profile);
    chat.answerProposal(change, true, profile, at);
    chat.setDelivered(turn, DELIVERED, at);
  }

  /** Deletes the conversations that nobody continued. */
  forgetIdle(): void {
    const before = this.#deps.now().getTime() - this.#limits.idleMs;
    for (const [id, visitor] of this.#visitors) if (!visitor.isBusy && visitor.lastSeen < before) this.#forget(id, visitor);
  }

  close(): void {
    for (const [id, visitor] of this.#visitors) this.#forget(id, visitor);
  }

  #forget(id: string, visitor: Visitor): void {
    visitor.db.close();
    this.#visitors.delete(id);
  }

  /** Kept in memory only, so no address is saved. */
  #count(address: string): boolean {
    const day = israelDate(this.#deps.now());
    if (this.#counts.day !== day) this.#counts = { day, messages: new Map() };
    const network = networkOf(address);
    const count = this.#counts.messages.get(network) ?? 0;
    if (count >= this.#limits.messagesPerDay) return false;
    this.#counts.messages.set(network, count + 1);
    return true;
  }

  #open(id: string, start: Company): Visitor {
    const { demo, saved, titles, profile, now, log, connect, spending } = this.#deps;
    if (this.#visitors.size >= this.#limits.visitors) {
      const [oldest] = [...this.#visitors].filter(([, one]) => !one.isBusy).sort(([, a], [, b]) => a.lastSeen - b.lastSeen);
      if (oldest) this.#forget(...oldest);
    }
    const db = new Database(demo);
    db.pragma('foreign_keys = ON');
    const store = Object.assign(new Store(db), { chat: new VisitorChat(db, start) });
    const triages = new DemoTriages(saved);
    const conversation = new Conversation({
      store, profile, now, log, triages, alsoCalled: titles, limits: this.#limits.spend,
      // Every request also counts in the spending of all visitors. That record holds no words of theirs.
      connect: (onRequest) => async (question) => {
        const at = now();
        const turn = spending.startTurn({ channel: CHANNEL, profileId: profile.id, messageId: null, day: israelDate(at), message: '' }, at);
        if (turn === null) throw new Error('The spending could not be written');
        const answer = await connect((usd) => {
          onRequest(usd);
          spending.reserve(turn, usd, this.#limits.spend);
        })(question);
        spending.settle(turn, answer.costUsd);
        return answer;
      },
    });
    const visitor = { db, store, conversation, triages, lastSeen: now().getTime(), isBusy: false };
    this.#visitors.set(id, visitor);
    return visitor;
  }
}
