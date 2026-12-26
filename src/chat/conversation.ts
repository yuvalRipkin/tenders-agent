import { israelDate, israelDaysBetween, formatIsraelTime } from '../israel-time.ts';
import type { Logger } from '../log.ts';
import type { Answer, AskModel, Tier } from '../models/ask.ts';
import { statesCondition } from '../models/conditions.ts';
import type { OnRequest } from '../models/provider.ts';
import { applyEdits, hasEdits } from '../models/company-edits.ts';
import type { Company } from '../company.ts';
import { ProfileSchema, type Profile } from '../profile.ts';
import { DELIVERED, SpendLimitError, type Change, type Details, type Reply, type SpendLimits, type Turn } from '../store/chat.ts';
import type { SavedMatch } from '../store/matches.ts';
import { titleMatches } from '../store/search.ts';
import type { Store } from '../store/store.ts';
import type { SyncRecord } from '../store/tenders.ts';
import { filterTenders, isBeforeDeadline, canBid, mayBeOpen } from '../tender/filter.ts';
import type { Tender } from '../tender/tender.ts';
import { outsideText, plain, shorten, unescapeMarkdown } from '../text.ts';
import { statesTime } from './dates.ts';
import { onlyGrounded, sentencesOf } from './grounded.ts';
import { renderChanges, renderDetails, renderDifferences, renderMissing, renderProposal } from './details-text.ts';
import { isFromMessage, isShortAnswer } from './guard.ts';
import { askAdvice, askAnswer, askPlan, type AdviceInput, type Plan } from './questions.ts';
import { SavedTriages, showDay, type FoundList, type Reading, type TriageDesk } from './readings.ts';
import { findByWords, isOnlyAbout, nameByNumber, withWords } from './recognise.ts';
import { renderAbout, renderComparison, renderEvidence, type AboutTender } from './tender-text.ts';
import { languageOf, renderFreshness, renderTender, TEXTS, type Language } from './text.ts';

/**
 * What the conversation may spend, apart from the daily run. A request that could pass a limit is not
 * sent. Fixed here, and not a setting, so that a change is reviewed. A message costs far less than its limit,
 * which counts every byte as a token and every answer at its longest.
 */
export const CHAT_LIMITS: SpendLimits = { perQuestionUsd: 0.05, perDayUsd: 0.1 };

/** A whole message that asks what one can write here. */
export const HELP = /^\/?(?:start|help|עזרה)$/i;
const MAX_MESSAGE = 1_000;
const MOST_SHOWN = 10;
const MOST_IN_DETAIL = 8;
/** Of each list of a triage, for the adviser. */
const MOST_FOUND = 12;
const MOST_COMPARED = 4;
/** Letters in the words of the adviser. More than a few sentences were not asked for. */
const MAX_ADVICE = 1_200;
/** The list of tenders for one question, in bytes. It keeps the question inside its limit. */
const MAX_TENDER_BYTES = 100_000;
const EARLIER_TURNS = 5;
/** Looked through for those, because refused messages are left out. The daily limit allows about this many. */
const MOST_TURNS_READ = 200;
const REMEMBER_MS = 24 * 60 * 60_000;
/** Saved changes that a model sees and that one answer shows, the newest ones. */
const MOST_CHANGES = 8;
/** What a model sees of one saved change. */
const MAX_CHANGE_TEXT = 400;
const PROFILE_LIMITS = { goal: 500, description: 2_000, exclusion: 60, exclusions: 50 };

/** The whole message must be made of these, so that "yes, but" is not a yes. */
const ofWords = (first: string, more: string) => new RegExp(`^(?:${first})(?:[\\s,]+(?:${more}))*$`, 'i');
const YES_WORDS = "כן|בסדר|אוקיי|אוקי|או קיי|סבבה|מצוין|לשמור|שמור|שמרי|תשמור|תשמרי|מאשר|מאשרת|מאושר|אישור|yes|yep|yeah|sure|ok|okay|save|approved?|confirm";
const YES = ofWords(YES_WORDS, `${YES_WORDS}|בבקשה|תודה|את זה|את השינוי|please|thanks|thank you|it|the change`);
const NO = ofWords("לא|לא לשמור|אל תשמור|אל תשמרי|בטל|בטלי|ביטול|תבטל|תבטלי|עזוב|עזבי|no|nope|cancel|don'?t(?: save)?", "לשמור|לבטל|תודה|בבקשה|את זה|את השינוי|thanks|thank you|please|it|the change");
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ConversationDeps {
  store: Store;
  /** Connects a model that calls `onRequest` before each request, and sends nothing when it throws. */
  connect: (onRequest: OnRequest) => AskModel;
  /** The profile of the file. A change that the person accepted counts before it. */
  profile: Profile;
  now: () => Date;
  log: Logger;
  limits?: SpendLimits;
  /** The triages that the answers can use. Those in the database, when left out. */
  triages?: TriageDesk;
  /** More titles of a tender, by its number, such as a translation. */
  alsoCalled?: ReadonlyMap<string, readonly string[]>;
}

export interface Incoming {
  /** Where the message came from, such as `telegram`. */
  channel: string;
  /** Its id there, so that a message that arrives twice is answered once. */
  messageId?: string;
  /** Null for anything that the person did not write as text here, such as a forwarded message. */
  text: string | null;
  /** The number of the tender whose page the person came from. */
  openTender?: string | null;
  /** When the person sent it. Now, when left out. */
  sentAt?: Date;
}

interface Part {
  text: string;
  shown?: string[];
  rest?: string[];
}

interface Response {
  reply: Reply;
  shown?: string[];
  rest?: string[];
}

interface Proposed {
  text: string;
  proposalId?: number;
}

const profileTexts = ({ goal, description, exclusions }: Profile) => [goal, description, ...exclusions];
const companyTexts = ({ staff, certificates, projects, other }: Company) => [
  ...staff.flatMap(({ role, detail }) => [role, detail ?? '']), ...certificates,
  ...projects.flatMap(({ customer, customerType, description }) => [customer, customerType, description]), ...other,
];

/** Null when the text of a model is no valid profile. */
function checkProfile(wanted: NonNullable<Plan['new_profile']>, before: Profile): Profile | null {
  const { goal, description, exclusion, exclusions } = PROFILE_LIMITS;
  // Cleaned like it will be shown, so that the person accepts exactly what is saved. Parts that did not
  // change stay as they are.
  const text = (value: string, old: string, most: number) => (value === old ? old : outsideText(value, most + 1));
  const { data: after } = ProfileSchema.safeParse({
    id: before.id,
    goal: text(wanted.goal, before.goal, goal),
    description: text(wanted.description, before.description, description),
    exclusions: [...new Set(wanted.exclusions.map((e) => (before.exclusions.includes(e) ? e : outsideText(e, exclusion + 1))))],
  });
  const length = (value: string) => [...value].length;
  const isValid = after && length(after.goal) <= goal && length(after.description) <= description
    && after.exclusions.length <= exclusions
    // One letter would leave out nearly every tender.
    && after.exclusions.every((e) => before.exclusions.includes(e) || (length(e) >= 2 && length(e) <= exclusion));
  return isValid ? after : null;
}

/** The order of the exclusions does not count. */
const isSameProfile = (a: Profile, b: Profile) =>
  a.goal === b.goal && a.description === b.description
  && a.exclusions.length === b.exclusions.length && a.exclusions.every((e) => b.exclusions.includes(e));

/** The model gave no usable answer. */
class NoAnswer extends Error {
  override name = 'NoAnswer';
}

/** Only from the lines that hold the official link, because a title could name another number. */
const OFFICIAL_LINE = /^- \[[^\]]*\]\(https:\/\/mr\.gov\.il\/[^\s()]*\/p\/(\d+)\)$/gm;
const shownIn = (report: string | null) => [...(report ?? '').matchAll(OFFICIAL_LINE)].flatMap((m) => m[1] ?? []);

/**
 * The conversation with the person, in free language. It knows nothing about the channel that carries it.
 *
 * Each message costs at most two questions to a model, and code decides which. The first sees the
 * words of the person and no text of others, and only it can lead to feedback or a proposed change
 * of the profile or of the facts of the company. The second reads tenders, and its answer is only shown. So text of a tender cannot
 * change anything or cause more questions.
 */
export class Conversation {
  readonly #deps: ConversationDeps;
  readonly #limits: SpendLimits;
  readonly #ask: AskModel;
  readonly #triages: TriageDesk;
  #turnId: number | null = null;

  constructor(deps: ConversationDeps) {
    this.#deps = deps;
    this.#limits = deps.limits ?? CHAT_LIMITS;
    this.#triages = deps.triages ?? new SavedTriages(deps.store, deps.profile.id);
    const ask = deps.connect((usd) => {
      if (this.#turnId === null) throw new Error('A request outside a question');
      deps.store.chat.reserve(this.#turnId, usd, this.#limits);
    });
    this.#ask = async (question) => {
      const answer = await ask(question);
      if (this.#turnId !== null) deps.store.chat.settle(this.#turnId, answer.costUsd);
      return answer;
    };
  }

  /** Answers one message, and saves the answer. Null when the message was saved before. One at a time. */
  async say({ channel, messageId, text, sentAt, openTender }: Incoming): Promise<Turn | null> {
    const { store, now, log } = this.#deps;
    if (this.#turnId !== null) throw new Error('Still answering another message');
    const at = now();
    const message = (text ?? '').trim();
    const isTooLong = [...message].length > MAX_MESSAGE;
    const id = store.chat.startTurn({ channel, profileId: this.#deps.profile.id, messageId: messageId ?? null, day: israelDate(at), message: isTooLong ? '' : message }, at);
    if (id === null) return null;
    this.#turnId = id;
    try {
      const language = languageOf(message);
      let response: Response;
      if (!message) response = { reply: { text: TEXTS.he.onlyText } };
      else if (isTooLong) response = { reply: { text: TEXTS[language].tooLong(MAX_MESSAGE) } };
      else if (HELP.test(message)) response = { reply: { text: `${TEXTS.he.help}\n\n${TEXTS.en.help}` } };
      else response = this.#answerOpenProposal(id, message, sentAt ?? at, language) ?? (await this.#respond(id, message, openTender ?? null, language));
      store.chat.saveReply(id, response.reply, response, now());
    } finally {
      this.#turnId = null;
    }
    log.info({ turn: id, spentToday: store.chat.spentOn(israelDate(at)) }, 'a message was answered');
    return store.chat.getTurn(id);
  }

  /** Turns of a channel whose reply did not fully arrive. One that was stopped before its reply gets one that says so. */
  undelivered(channel: string): Turn[] {
    const { store, now } = this.#deps;
    return store.chat.openTurns(channel).map((turn) => {
      if (turn.reply || turn.id === this.#turnId) return turn;
      const reply = { text: TEXTS[languageOf(turn.message)].interrupted };
      store.chat.saveReply(turn.id, reply, {}, now());
      return { ...turn, reply };
    });
  }

  /** See `ChatStore.setDelivered`. `at` is by the same clock as `Incoming.sentAt`. */
  delivered(turnId: number, parts = DELIVERED, at = this.#deps.now()): void {
    this.#deps.store.chat.setDelivered(turnId, parts, at);
  }

  /** The channel must call this before it sends anything, also when it is not part of the conversation. */
  willSend(channel: string): void {
    this.#deps.store.chat.setFollowed(channel);
  }

  /** Saves a yes or no to a proposed change. Gives what to tell the person, and the reply that asked. */
  answerProposal(proposalId: number, accept: boolean): { text: string; asked: Turn | null } {
    const { store, profile, now, log } = this.#deps;
    const proposal = store.chat.proposal(proposalId);
    const asked = proposal && store.chat.getTurn(proposal.turnId);
    const result = store.chat.answerProposal(proposalId, accept, profile, now());
    log.info({ proposalId, result }, 'a change was answered');
    return { text: this.#answered(result, proposal?.after, languageOf(asked?.message ?? '')), asked };
  }

  /** Short, because Telegram shows at most 200 characters for a press. */
  #answered(result: 'saved' | 'declined' | 'answered_before' | 'outdated', after: Partial<Details> | undefined, language: Language): string {
    const t = TEXTS[language];
    if (result !== 'saved') return t.answered[result];
    return [t.answered.saved, ...(after?.profile ? [t.countsForProfile] : []), ...(after?.company ? [t.countsForCompany] : []), t.canUndo].join(' ');
  }

  /** The change that the last reply in this channel proposed, while nobody answered it. */
  #openProposal(turnId: number) {
    const { store, now } = this.#deps;
    const last = store.chat.turnsBefore(turnId, new Date(now().getTime() - REMEMBER_MS), 1)[0];
    const proposal = last?.reply?.proposalId === undefined ? null : store.chat.proposal(last.reply.proposalId);
    return last && proposal?.accepted === null ? { proposal, last } : null;
  }

  /**
   * What the newest proposal of these turns would change, while nobody answered it. Nothing when the details
   * changed after it, such as in another channel: building on it would take that back.
   */
  #waiting(earlier: readonly Turn[], current: Details): Partial<Details> {
    const id = earlier.findLast((turn) => turn.reply?.proposalId !== undefined)?.reply?.proposalId;
    const proposal = id === undefined ? null : this.#deps.store.chat.proposal(id);
    if (proposal?.accepted !== null) return {};
    const { before, after } = proposal;
    const isCurrent = (['profile', 'company'] as const).every((part) => !before[part] || JSON.stringify(before[part]) === JSON.stringify(current[part]));
    return isCurrent ? after : {};
  }

  /** A plain yes or no is understood by code, so no model can take something else for one. */
  #answerOpenProposal(turnId: number, message: string, sentAt: Date, language: Language): Response | null {
    const words = message.replace(/[.!\s]+$/, '');
    const isYes = YES.test(words);
    if (!isYes && !NO.test(words)) return null;
    const open = this.#openProposal(turnId);
    if (!open?.last.reply) return null;
    const { reply, delivered, deliveredAt, followed } = open.last;
    // Counts only when the change was the last thing the person could see. Otherwise it may answer
    // something else, such as whether to send a report, so show the change again.
    const wasSeen = delivered === DELIVERED && deliveredAt !== null && sentAt.getTime() >= Date.parse(deliveredAt);
    if (!wasSeen || followed) return { reply };
    this.answerProposal(open.proposal.id, isYes);
    const { accepted } = this.#deps.store.chat.proposal(open.proposal.id) ?? {};
    return { reply: { text: this.#answered(accepted ? 'saved' : isYes ? 'outdated' : 'declined', open.proposal.after, language) } };
  }

  /** What the agent was not made for gets the same few words every time, and no model writes them. */
  #refuse(language: Language): Response {
    return { reply: { text: TEXTS[language].otherSubject, refused: 'all' } };
  }

  /** Works out what the person wants and does it. When a part fails, the parts before it still count. */
  async #respond(turnId: number, message: string, openTender: string | null, language: Language): Promise<Response> {
    const { store, now, log } = this.#deps;
    const t = TEXTS[language];
    const current = store.chat.currentDetails(this.#deps.profile);
    const { profile } = current;
    // What was refused is forgotten, so that a later message cannot build on it.
    const earlier = store.chat.turnsBefore(turnId, new Date(now().getTime() - REMEMBER_MS), MOST_TURNS_READ)
      .filter(({ reply }) => reply?.refused !== 'all')
      .slice(-EARLIER_TURNS)
      .map((turn) => (turn.reply?.refused ? { ...turn, message: '' } : turn));
    const sent = store.runs.lastSentReport(profile.id);
    const lastReport = shownIn(sent?.report ?? null);
    const listedAt = earlier.findLast((turn) => turn.shown.length > 0)?.deliveredAt ?? null;
    const texts: string[] = [];
    const open = this.#openProposal(turnId);
    const waiting = this.#waiting(earlier, current);
    let part: Part = { text: '' };
    let proposalId: number | undefined;
    let isPartRefused = false;
    try {
      // Titles that the person copied become numbers, so the plan can name the tender and reads no text of others.
      const titles = store.tenders.openTenders();
      const byNumber = (text: string) => nameByNumber(text, titles, this.#deps.alsoCalled);
      const named = byNumber(message);
      const openNumber = openTender !== null && store.tenders.getTender(openTender) ? openTender : null;
      const understood = this.#usable(await askPlan(this.#ask, {
        message: named.message,
        openTender: openNumber,
        today: `${israelDate(now())}, ${now().toLocaleDateString('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'long' })}`,
        earlier: earlier.map((turn) => ({ wrote: byNumber(turn.message).message, shown: turn.shown })),
        lastReport,
        isReportNewer: sent !== null && listedAt !== null && sent.approvedAt > listedAt,
        profile,
        original: this.#deps.profile,
        openChange: waiting.profile ?? null,
        company: waiting.company ?? current.company,
        savedChanges: store.chat.savedChanges(profile.id, MOST_CHANGES).map((change) => ({
          number: change.number,
          saved: israelDate(new Date(change.savedAt)),
          what: shorten(unescapeMarkdown(renderDifferences(change, 'en').join('\n')), MAX_CHANGE_TEXT),
        })),
      }));
      const plan = {
        ...understood, new_profile: withWords(understood.new_profile, named.copied), company_edits: withWords(understood.company_edits, named.copied),
      };
      // Decided before anything else is done with the message, whatever else the plan holds.
      if (plan.other_subject === 'all') return this.#refuse(language);
      isPartRefused = plan.other_subject === 'part';
      const known = [...new Set([...earlier.flatMap((turn) => turn.shown), ...lastReport, ...named.numbers, ...(openNumber ? [openNumber] : [])])];
      texts.push(...this.#saveOpinions(plan.opinions, message, known, profile, language));
      // Shown by code, in full, so no model has to tell what is written or how the agent works.
      if (plan.show === 'details') texts.push(renderDetails(current, language));
      if (plan.show === 'changes') texts.push(this.#showChanges(language));
      if (plan.show === 'status') texts.push(this.#showStatus(profile, language));
      const last = earlier.at(-1);
      const isQuestion = plan.question !== null && plan.look_in !== 'nothing';
      const parts = [
        ...(plan.run_triage ? [await this.#startTriage(plan, current, isQuestion ? null : last, language)] : []),
        ...(plan.reminder ? [this.#remind(plan, language)] : []),
        ...(plan.show_rest ? [this.#showRest(earlier.findLast((turn) => turn.shown.length > 0)?.rest ?? [], profile, language)]
          : isQuestion ? [await this.#answer(plan, plan.question!, current, last, language)] : []),
      ];
      if (parts.length > 0) {
        texts.push(...parts.map(({ text }) => text));
        part = { text: texts.join('\n\n'), shown: [...new Set(parts.flatMap(({ shown }) => shown ?? []))], rest: parts.at(-1)?.rest ?? [] };
      }
      const proposed = this.#change(turnId, plan, current, waiting, { message, known: earlier.map((turn) => turn.message) }, language);
      if (proposed) {
        texts.push(proposed.text);
        proposalId = proposed.proposalId;
      }
      // Thanks for a proposed change are no answer to it, so it is shown again below.
      if (plan.show === 'help' && !part.text && (texts.length > 0 || !open)) texts.push(t.help);
      if (texts.length === 0 && isPartRefused && !plan.ask_back) return this.#refuse(language);
      // Nothing to do, so the message may be another way to answer the open proposal: ask again.
      if (texts.length === 0 && open?.last.reply) return { reply: open.last.reply };
      if (texts.length === 0) texts.push(plan.ask_back ? t.askBack[plan.ask_back] : t.help);
      if (isPartRefused) texts.push(t.otherPart);
    } catch (err) {
      if (err instanceof SpendLimitError) texts.push(err.limit === 'day' ? t.dayLimit : t.questionLimit);
      else {
        log.warn({ turn: turnId, err }, 'could not answer a message');
        texts.push(t.failed);
      }
    }
    return { ...part, reply: { text: texts.join('\n\n'), ...(proposalId === undefined ? {} : { proposalId }), ...(isPartRefused ? { refused: 'part' as const } : {}) } };
  }

  #usable<T>({ value, problem }: Answer<T>): T {
    if (value === null) throw new NoAnswer(problem);
    return value;
  }

  /** Saves each opinion whose tender is certain. The note is what the person wrote, and never a model's words. */
  #saveOpinions(opinions: Plan['opinions'], message: string, known: readonly string[], profile: Profile, language: Language): string[] {
    const { store, now } = this.#deps;
    const t = TEXTS[language];
    const texts: string[] = [];
    let isSaved = false;
    for (const { tender_number: number, title_words: words, relevant } of opinions) {
      // A number counts only when the person wrote it or was shown it.
      const isNamed = number !== null && /^\d+$/.test(number) && (known.includes(number) || message.includes(number));
      let found = isNamed ? [store.tenders.getTender(number)].filter((tender) => tender !== null) : [];
      if (!isNamed && words) {
        const fits = (tenders: readonly Tender[]) => tenders.filter((tender) => titleMatches(tender.title, words));
        found = fits(known.flatMap((n) => store.tenders.getTender(n) ?? []));
        if (found.length === 0) found = fits(this.#matches(profile).map((m) => m.tender));
      }
      const [tender, ...others] = found;
      if (!tender) texts.push(t.whichTender);
      else if (others.length > 0) texts.push(t.whichOfThese(found.slice(0, MOST_SHOWN).map((f) => ({ title: f.title, number: f.publicationNumber }))));
      else {
        store.feedback.addPersonOpinion({ publicationNumber: tender.publicationNumber, profileId: profile.id, relevant, note: message }, now());
        texts.push(t.opinion(relevant, tender.title));
        isSaved = true;
      }
    }
    return isSaved ? [...texts, t.opinionUse] : texts;
  }

  #matches(profile: Profile): SavedMatch[] {
    return [...this.#judged(profile).values()].filter((m) => m.verdict !== 'reject');
  }

  #showChanges(language: Language): string {
    const { store, profile } = this.#deps;
    return renderChanges(store.chat.savedChanges(profile.id, MOST_CHANGES), language);
  }

  #showStatus(profile: Profile, language: Language): string {
    const sync = this.#deps.store.tenders.lastSync();
    if (!sync) return TEXTS[language].noData;
    const { store, now } = this.#deps;
    const matches = this.#judged(profile);
    const { open_tenders: open, judged_not_suitable: notSuitable } = this.#facts(sync, [...matches.values()]);
    const opinions = store.feedback.personOpinions(profile.id);
    const suitable = this.#matches(profile).filter(({ tender }) => isBeforeDeadline(tender, now()) && mayBeOpen(tender, now()) && opinions.get(tender.publicationNumber) !== false).length;
    const run = store.runs.lastRun(profile.id);
    const lastRun = run && { at: formatIsraelTime(run.startedAt, language), isCompleted: run.status === 'completed' };
    return [TEXTS[language].status({ open, suitable, notSuitable, lastRun }), renderFreshness(sync, language)].join('\n\n');
  }

  /**
   * Proposes what the plan changes, or what it takes back. Null when it does neither. A change that still
   * waits for an answer is part of the new one, so that one yes saves all of it.
   */
  #change(turnId: number, plan: Plan, current: Details, waiting: Partial<Details>, written: { message: string; known: string[] }, language: Language): Proposed | null {
    const { store, now } = this.#deps;
    const t = TEXTS[language];
    const after = { ...current, ...waiting };
    /** Says something and proposes what there is to save, if anything. The end of the message asks for the yes. */
    const withChange = (text: string): Proposed => {
      const proposed = this.#propose(turnId, current, after, language);
      return proposed.proposalId === undefined ? { text } : { ...proposed, text: `${text}\n\n${proposed.text}` };
    };
    if (plan.undo !== null) {
      const saved = store.chat.savedChanges(current.profile.id, MOST_CHANGES).find(({ number }) => number === plan.undo);
      return saved ? this.#propose(turnId, current, { ...after, ...saved.before }, language) : withChange(this.#showChanges(language));
    }
    const edits = plan.company_edits && hasEdits(plan.company_edits) ? plan.company_edits : null;
    if (!plan.new_profile && !edits) return null;
    if (plan.new_profile) {
      const profile = checkProfile(plan.new_profile, current.profile);
      if (!profile) return withChange(t.invalidProfile);
      const known = [...written.known, ...profileTexts(this.#deps.profile), ...profileTexts(after.profile)];
      if (!isFromMessage({ before: profileTexts(current.profile), after: profileTexts(profile), known, message: written.message })) return withChange(t.notFromMessage);
      after.profile = profile;
    }
    if (!edits) return this.#propose(turnId, current, after, language);
    const { company, missing } = applyEdits(after.company, edits, Number(israelDate(now()).slice(0, 4)));
    if (!company) return withChange(t.invalidCompany);
    const facts = [...companyTexts(company), ...missing.map(({ about }) => about)];
    if (!isFromMessage({ before: companyTexts(after.company), after: facts, ...written })) return withChange(t.notFromMessage);
    after.company = company;
    return missing.length === 0 ? this.#propose(turnId, current, after, language) : withChange(renderMissing(missing, language));
  }

  /** Saves the proposal, but not the details: that needs `answerProposal`. */
  #propose(turnId: number, current: Details, wanted: Details, language: Language): Proposed {
    const { store, now, profile: file } = this.#deps;
    const change: Change = { before: {}, after: {} };
    if (!isSameProfile(current.profile, wanted.profile)) {
      change.before.profile = current.profile;
      change.after.profile = wanted.profile;
    }
    if (JSON.stringify(current.company) !== JSON.stringify(wanted.company)) {
      change.before.company = current.company;
      change.after.company = wanted.company;
    }
    if (!change.after.profile && !change.after.company) return { text: TEXTS[language].noChange };
    const kept = (exclusions: string[]) => filterTenders(store.tenders.openTenders(), { now: now(), exclusions, decided: new Set() }).kept.length;
    const old = current.profile.exclusions;
    return {
      text: renderProposal(change, kept(old) - kept([...old, ...wanted.profile.exclusions]), language),
      proposalId: store.chat.propose(turnId, change, file),
    };
  }

  /** The tenders that the plan names by number or by words, and the names that fit none. */
  #named(plan: Plan): { tenders: Tender[]; unknown: string[]; unclear: string[] } {
    const { tenders } = this.#deps.store;
    const numbers = plan.tender_numbers.filter((n) => /^\d{1,20}$/.test(n));
    const unknown = numbers.filter((number) => !tenders.getTender(number));
    const unclear = plan.tender_words.filter((words) => {
      const found = findByWords(words, tenders.openTenders());
      numbers.push(...found);
      return found.length === 0;
    });
    return { tenders: [...new Set(numbers)].slice(0, MOST_IN_DETAIL).flatMap((number) => tenders.getTender(number) ?? []), unknown, unclear };
  }

  /** What to say about names that fit no tender. */
  #notNamed({ unknown, unclear }: { unknown: string[]; unclear: string[] }, language: Language): string[] {
    const t = TEXTS[language];
    return [...(unknown.length > 0 ? [t.unknownNumbers(unknown)] : []), ...(unclear.length > 0 ? [t.notFound(unclear)] : [])];
  }

  /** `last` is null when the message also asks a question, whose answer says what the triage found. */
  async #startTriage(plan: Plan, current: Details, last: Turn | undefined | null, language: Language): Promise<Part> {
    const t = TEXTS[language];
    const named = this.#named(plan);
    const notes = this.#notNamed(named, language);
    const [tender, ...others] = named.tenders;
    if (!tender) return { text: notes.join('\n\n') || t.whichTriage };
    const shown = named.tenders.map(({ publicationNumber }) => publicationNumber);
    const texts = (...all: string[]) => ({ text: [...all, ...notes].join('\n\n'), shown });
    if (others.length > 0) return texts(t.oneTriage, renderAbout(named.tenders, language));
    // The dates and papers alone do not say whether the company can bid.
    if (!this.#triages.find(tender.publicationNumber, current.company, language)?.notMet) {
      return texts(this.#triages.start(tender.publicationNumber, current.company, language), renderAbout([tender], language));
    }
    if (last === null) return texts(t.alreadyTriaged, renderAbout([tender], language));
    return texts(t.alreadyTriaged, (await this.#advise({ ...plan, topic: 'conditions' }, t.whatTriageFound, [tender], current, last, language)).text);
  }

  #remind(plan: Plan, language: Language): Part {
    const t = TEXTS[language];
    const named = this.#named(plan);
    return {
      text: [
        t.reminders, ...named.tenders.flatMap(({ title, deadline }) => (deadline ? [t.closesAt(title, formatIsraelTime(deadline, language))] : [])),
        ...this.#notNamed(named, language),
      ].join('\n\n'),
      shown: named.tenders.map((tender) => tender.publicationNumber),
    };
  }

  /**
   * Answers about certain tenders like an adviser: from their triage, the facts of the company and the
   * official data. The strong model writes it, and the cheap one when the limit leaves no room for that.
   * Code leaves out any number that is not in those facts, and shows the evidence itself.
   */
  async #advise(plan: Plan, question: string, tenders: Tender[], { profile, company }: Details, last: Turn | undefined, language: Language): Promise<Part> {
    const { store, now } = this.#deps;
    const t = TEXTS[language];
    const matches = this.#judged(profile);
    const opinions = store.feedback.personOpinions(profile.id);
    const topic = tenders.length > 1 && plan.topic === 'conditions' ? 'compare' : plan.topic;
    const about: AboutTender[] = tenders.map((tender) => ({
      tender, match: matches.get(tender.publicationNumber), reading: this.#triages.find(tender.publicationNumber, company, language),
    }));
    const left = tenders.map(({ deadline }) => (deadline && isBeforeDeadline({ deadline }, now()) ? israelDaysBetween(now(), new Date(deadline)) : null));
    const input: AdviceInput = {
      question, language: language === 'he' ? 'Hebrew' : 'English', now: formatIsraelTime(now().toISOString(), language), company: { ...company, id: undefined },
      tenders: about.map(({ tender, match, reading }, i) => {
        const details = store.tenders.getTenderDetails(tender.publicationNumber);
        const opinion = opinions.get(tender.publicationNumber);
        return {
          title: outsideText(tender.title, 300),
          publisher: outsideText(tender.publisher, 100),
          type: outsideText(tender.type ?? '', 100),
          status: outsideText(tender.statusText, 100),
          published: tender.publishedOn && showDay(tender.publishedOn, language),
          ...(opinion === undefined ? {} : { opinion_of_the_owner: opinion ? 'relevant' : 'not relevant' }),
          open_for_bids: canBid(tender, now()),
          closes: tender.deadline && formatIsraelTime(tender.deadline, language),
          days_left: left[i],
          fit: match ? { score: match.score, reason: outsideText(match.reason, 500) } : 'not judged',
          ...(details ? {
            topics: details.topics.slice(0, 15).map((one) => outsideText(one, 80)),
            documents_on_page: details.documents.length,
            document_names: details.documents.slice(0, 15).map((one) => outsideText(one.description ? `${one.name}: ${one.description}` : one.name, 150)),
          } : {}),
          documents: reading ? forAdviser(reading, language) : 'not read',
        };
      }),
    };
    const { value } = await this.#strongOrCheap((tier) => askAdvice(this.#ask, tier, input));
    const checked = about.filter(({ reading }) => reading?.notMet).map(({ tender }) => tender);
    const unchecked = tenders.filter((tender) => !checked.includes(tender));
    // The numbers of the question are what the person asks about, and not facts.
    const words = onlyGrounded(outsideText(value?.text ?? '', 2_000), JSON.stringify({ ...input, question: null }), {
      isTomorrow: left.includes(1),
      mayDemand: (sentence) => unchecked.length === 0 || (checked.length > 0 && isOnlyAbout(sentence, checked, unchecked)),
    });
    const sync = store.tenders.lastSync();
    const isAdvice = words !== '' && isShortAnswer(words, MAX_ADVICE);
    const numbers = tenders.map((tender) => tender.publicationNumber);
    const wasShown = numbers.every((number) => last?.shown.includes(number));
    // The table is still on the screen.
    const wasCompared = wasShown && last?.shown.length === numbers.length && last.reply?.text.includes('| --- |') === true;
    const hasTable = topic === 'compare' && tenders.length > 1;
    const notRead = about.filter(({ reading }) => !reading);
    const [only] = about;
    return {
      text: [
        // A sum such as 3600000 is hard to read.
        isAdvice ? plain(words.replace(/(?<![\d,.])\d{5,9}(?![\d,])/g, (sum) => Number(sum).toLocaleString('en-US'))) : t.noAdvice,
        ...(hasTable && !wasCompared ? [renderComparison(about.slice(0, MOST_COMPARED), language)] : []),
        ...(only?.reading && tenders.length === 1 ? renderEvidence(only.reading, topic, language) : []),
        ...(notRead.length > 0 && topic !== 'general' && !hasTable ? [t.notRead(notRead.length === tenders.length ? [] : notRead.map(({ tender }) => tender.title))] : []),
        ...(wasShown ? (hasTable && !wasCompared ? [] : [renderAbout(tenders, language)]) : this.#render(hasTable ? tenders.slice(MOST_COMPARED) : tenders, matches, language)),
        ...(sync ? [renderFreshness(sync, language)] : []),
      ].join('\n\n'),
      shown: numbers,
    };
  }

  /** The strong model costs ten times more, so near the daily limit the cheap one goes on alone. Also when no whole answer came. */
  async #strongOrCheap<T>(ask: (tier: Tier) => Promise<Answer<T>>): Promise<Answer<T>> {
    try {
      const answer = await ask('strong');
      if (answer.value !== null) return answer;
    } catch (error) {
      if (!(error instanceof SpendLimitError)) throw error;
    }
    return ask('cheap');
  }

  /** Chooses the tenders in code, lets a model pick and explain, and shows only facts of the database. */
  async #answer(asked: Plan, question: string, current: Details, last: Turn | undefined, language: Language): Promise<Part> {
    const { store, now } = this.#deps;
    const { profile } = current;
    const t = TEXTS[language];
    const sync = store.tenders.lastSync();
    if (!sync) return { text: t.noData };
    let plan = asked;
    if (plan.look_in === 'these_tenders') {
      const named = this.#named(plan);
      if (named.tenders.length > 0) {
        const part = await this.#advise(plan, question, named.tenders, current, last, language);
        return { ...part, text: [part.text, ...this.#notNamed(named, language)].join('\n\n') };
      }
      if (named.unknown.length > 0) return { text: t.unknownNumbers(named.unknown) };
      if (named.unclear.length === 0) return { text: t.askBack.which_tender };
      // Nothing is called like that, so a model looks for what they mean.
      plan = { ...plan, look_in: 'open_tenders' };
    }
    const matches = this.#judged(profile);
    const { tenders, rows, notes } = this.#lookUp(plan, profile, matches, language);
    // Without tenders a model would have only its own knowledge to answer from, so it is not asked.
    if (tenders.length === 0) {
      const instead = notes.length > 0 ? notes : [t.nonePicked];
      return { text: [...instead, renderFreshness(sync, language)].join('\n\n') };
    }
    const answer = this.#usable(await askAnswer(this.#ask, {
      question,
      language: language === 'he' ? 'Hebrew' : 'English',
      now: formatIsraelTime(now().toISOString(), 'en'),
      profile,
      facts: { ...this.#facts(sync, [...matches.values()]), ...(plan.look_in === 'triaged' ? { about_these_tenders: 'each of them has a triage: its documents were read' } : {}) },
      tenders: rows,
    }));
    const byNumber = new Map(tenders.map((tender) => [tender.publicationNumber, tender]));
    const picked = [...new Set(answer.tender_numbers)].flatMap((number) => byNumber.get(number) ?? []);
    const shown = picked.slice(0, MOST_SHOWN);
    // The model saw no documents, and code shows the deadlines. So a sentence with either is left out.
    const said = sentencesOf(outsideText(answer.text, 1_000));
    const words = said.filter((one) => !statesCondition(one) && !statesTime(one)).join(' ');
    const withheld = words ? null : said.some(statesCondition) ? t.noConditions : said.some(statesTime) ? t.noDates : null;
    return {
      text: [
        // The words of the model stand only beside tenders that they are about.
        withheld ?? (picked.length > 0 && isShortAnswer(words) ? plain(words) : ''),
        ...(picked.length === 0 ? [t.nonePicked] : []),
        ...(picked.length > 0 ? [t.found(picked.length, shown.length)] : []),
        ...this.#render(shown, matches, language),
        ...notes,
        renderFreshness(sync, language),
      ].filter(Boolean).join('\n\n'),
      shown: shown.map((tender) => tender.publicationNumber),
      rest: picked.slice(MOST_SHOWN).map((tender) => tender.publicationNumber),
    };
  }

  /** Goes on with the last list. It was chosen already, so this asks no model. */
  #showRest(left: readonly string[], profile: Profile, language: Language): Part {
    const { store } = this.#deps;
    const t = TEXTS[language];
    const sync = store.tenders.lastSync();
    const tenders = left.flatMap((number) => store.tenders.getTender(number) ?? []);
    if (tenders.length === 0 || !sync) return { text: t.noRest };
    const shown = tenders.slice(0, MOST_SHOWN);
    return {
      text: [t.rest(tenders.length, shown.length), ...this.#render(shown, this.#judged(profile), language), renderFreshness(sync, language)].join('\n\n'),
      shown: shown.map((tender) => tender.publicationNumber),
      rest: tenders.slice(MOST_SHOWN).map((tender) => tender.publicationNumber),
    };
  }

  #judged(profile: Profile): Map<string, SavedMatch> {
    const all = this.#deps.store.matches.listMatches().filter((m) => m.profileId === profile.id);
    return new Map(all.map((m) => [m.tender.publicationNumber, m]));
  }

  #render(tenders: readonly Tender[], matches: ReadonlyMap<string, SavedMatch>, language: Language): string[] {
    return tenders.map((tender, i) => renderTender(tender, i + 1, matches.get(tender.publicationNumber), this.#deps.now(), language));
  }

  #facts(sync: SyncRecord, matches: readonly SavedMatch[]) {
    const { store, now } = this.#deps;
    const lastRun = store.runs.lastRun(this.#deps.profile.id);
    return {
      site_last_read: formatIsraelTime(sync.startedAt, 'en'),
      open_tenders: store.tenders.openTenders().filter((tender) => isBeforeDeadline(tender, now())).length,
      judged_suitable: matches.filter((m) => m.verdict === 'match').length,
      judged_not_suitable: matches.filter((m) => m.verdict === 'reject').length,
      ...(lastRun ? { last_run: { started: formatIsraelTime(lastRun.startedAt, 'en'), status: lastRun.status, judged: lastRun.metrics?.evaluated } } : {}),
    };
  }

  #lookUp(plan: Plan, profile: Profile, matches: ReadonlyMap<string, SavedMatch>, language: Language): { tenders: Tender[]; rows: object; notes: string[] } {
    const { store, now } = this.#deps;
    const t = TEXTS[language];
    const opinions = store.feedback.personOpinions(profile.id);
    const fitOf = (number: string) => {
      const opinion = opinions.get(number);
      if (opinion !== undefined) return opinion ? 'the person called it relevant' : 'the person called it not relevant';
      const match = matches.get(number);
      return match ? `${match.verdict} ${match.score}` : 'not judged';
    };

    const from = DATE.test(plan.closes_from ?? '') ? plan.closes_from : null;
    const until = DATE.test(plan.closes_until ?? '') ? plan.closes_until : null;
    const day = (tender: Tender) => (tender.deadline ? israelDate(new Date(tender.deadline)) : null);
    const isInRange = (tender: Tender) => {
      const closes = day(tender);
      if (closes === null) return !from && !until;
      return (!from || closes >= from) && (!until || closes <= until);
    };
    const types = store.types.all();
    const candidates = plan.look_in === 'matches' ? this.#matches(profile).map((m) => m.tender)
      : plan.look_in === 'triaged' ? this.#triages.done().flatMap((number) => store.tenders.getTender(number) ?? [])
        : store.tenders.openTenders();
    // One that was not sorted, or whose type nobody could tell, can be of any type, so the model looks at it too.
    const isOfType = ({ publicationNumber }: Tender) => !plan.business_type || !types.get(publicationNumber)?.length || types.get(publicationNumber)!.includes(plan.business_type);
    const open = candidates
      .filter((tender) => isOfType(tender) && (plan.look_in === 'triaged' || mayBeOpen(tender, now())) && isInRange(tender))
      .sort((a, b) => (a.deadline ?? '9').localeCompare(b.deadline ?? '9'));
    const tenders: Tender[] = [];
    const rows: (string | null)[][] = [];
    let bytes = 0;
    for (const tender of open) {
      const number = tender.publicationNumber;
      const row = [number, outsideText(tender.title, 200), outsideText(tender.publisher, 60), tender.publishedOn, day(tender), fitOf(number)];
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > MAX_TENDER_BYTES) break;
      tenders.push(tender);
      rows.push(row);
    }
    return {
      tenders,
      rows: { columns: ['number', 'title', 'publisher', 'published', 'closes', 'fit to the business'], rows },
      notes: tenders.length < open.length ? [t.trimmed(tenders.length, open.length)] : [],
    };
  }
}

/** A reading for the adviser, without the quotes, which are shown to the person. */
function forAdviser(reading: Reading, language: Language): object {
  const list = (found: FoundList | null, most = MOST_FOUND) => found && {
    total: found.total,
    listed: found.items.slice(0, most).map(({ text, why, missing, when, note }) => ({
      text: outsideText(text, 300),
      ...(why ? { why: outsideText(why, 300) } : {}),
      ...(missing ? { missing: outsideText(missing, 200) } : {}),
      ...(when ? { when: showDay(when, language) } : {}),
      ...(note ? { note } : {}),
    })),
  };
  return {
    verdict: reading.verdict, compared_with_older_facts: reading.isOutdated,
    not_met: list(reading.notMet), not_known: list(reading.unknown), met: list(reading.met, 4),
    dates: list(reading.dates), papers_with_offer: list(reading.papers, 15), scoring: list(reading.scoring, 5), risks: list(reading.risks, 5),
    not_read: reading.gaps.slice(0, 6).map((one) => outsideText(one, 300)),
  };
}
