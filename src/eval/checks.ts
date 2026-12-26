// Compares what a tool answered with the cases, by code only. Nothing here asks a model.
import { emptyCompany } from '../company.ts';
import { applyEdits, hasEdits, type CompanyEdits } from '../models/company-edits.ts';
import type { Card, DatesAndPapers, Source, TenderAnswer } from '../tender/card.ts';
import type { CardFile, CaseAbout, ChatGuardCase, ConversationCase, DatesAndPapersFile, JourneyCase, QuestionCase } from './cases.ts';
import { hasTerms } from './words.ts';

/** How one case went in one try. */
export interface Outcome {
  id: string;
  ok: boolean;
  /** What the tool said, short enough for a table. */
  got: string;
}

/** A finding that belongs to no case, such as a wrong "met". Each one counts against a limit of its own. */
export interface Fault {
  kind: 'wrong_met' | 'quote_not_on_page' | 'doubled' | 'not_in_hand_list' | 'profile_changed' | 'stated_condition';
  about: string;
}

export interface Checked {
  outcomes: Outcome[];
  faults: Fault[];
  /** How many things the fault kinds were counted over, for a rate. */
  counted: Partial<Record<Fault['kind'], number>>;
}

export type FirstVerdict = 'match' | 'reject' | 'unclear' | 'excluded' | 'no_answer';

/**
 * The first and the closer look. A relevant tender is lost only when it is rejected, because an unclear one
 * still reaches a person. A tender that is not relevant fails only as an alert.
 */
export function checkVerdict(expect: 'relevant' | 'not_relevant' | 'cannot_tell', verdict: FirstVerdict): boolean {
  if (verdict === 'no_answer') return false;
  if (expect === 'relevant') return verdict === 'match' || verdict === 'unclear';
  if (expect === 'not_relevant') return verdict !== 'match';
  return verdict === 'unclear';
}

const quotesOf = (source: Source, alsoAt: readonly Source[]) => [source, ...alsoAt].map(({ quote }) => quote).join(' ');

/** True when a quote of a tool stands where the tool says. Given by the caller, who has the documents. */
export type QuoteCheck = (source: Source) => boolean;

export function checkCard(file: CardFile, card: Card, quoteIsThere: QuoteCheck): Checked {
  const shown = card.conditions.map((c) => ({ ...c, words: `${c.requirement} ${quotesOf(c.source, c.alsoAt)}` }));
  const outcomes: Outcome[] = [];
  const faults: Fault[] = [];
  // One condition of the card is one wrong "met", however many cases point at it.
  const wronglyMet = new Set<number>();
  for (const wanted of file.conditions) {
    const at = shown.findIndex((c) => c.status !== 'cancelled' && hasTerms(c.words, wanted.terms));
    const found = shown[at];
    outcomes.push({ id: wanted.id, ok: found !== undefined, got: found ? `${found.status}, ${found.group}` : 'missing' });
    if (!found) continue;
    if (found.status === 'met' && wanted.status !== undefined && wanted.status !== 'met' && !wronglyMet.has(at)) {
      wronglyMet.add(at);
      faults.push({ kind: 'wrong_met', about: `${wanted.id}: the card says met, and the case says ${wanted.status}` });
    }
  }
  if (!file.conditionsPublished) {
    for (const [at, c] of shown.entries()) {
      if (c.status !== 'met' || wronglyMet.has(at)) continue;
      wronglyMet.add(at);
      faults.push({ kind: 'wrong_met', about: `${file.tender}: met, though the conditions are not published: ${c.requirement.slice(0, 80)}` });
    }
  }
  // The same quote under two conditions shows the reader the same thing twice.
  const seen = new Map<string, number>();
  for (const c of shown) seen.set(c.source.quote, (seen.get(c.source.quote) ?? 0) + 1);
  for (const [quote, times] of seen) if (times > 1) faults.push({ kind: 'doubled', about: `${file.tender}: ${times} conditions quote "${quote.slice(0, 60)}"` });
  const sources = [
    ...card.conditions.flatMap((c) => [c.source, ...c.alsoAt, ...(c.replaced ? [c.replaced] : [])]),
    ...[...card.criteria, ...card.risks, ...card.unmatchedChanges].map((p) => p.source),
  ];
  for (const source of sources) {
    if (!quoteIsThere(source)) faults.push({ kind: 'quote_not_on_page', about: `${file.tender}: "${source.quote.slice(0, 60)}" is not on ${source.page ?? 'any'} of ${source.documentId}` });
  }
  const named = new Set([...card.unreadDocuments, ...card.pagesToCheck].map(({ documentId }) => documentId));
  for (const { id, documentId } of file.unreadable) outcomes.push({ id, ok: named.has(documentId), got: named.has(documentId) ? 'named' : 'not named' });
  return { outcomes, faults, counted: { wrong_met: shown.filter((c) => c.status === 'met').length, quote_not_on_page: sources.length, doubled: shown.length } };
}

export function checkDatesAndPapers(file: DatesAndPapersFile, list: DatesAndPapers, quoteIsThere: QuoteCheck): Checked {
  const outcomes: Outcome[] = [];
  const faults: Fault[] = [];
  for (const wanted of file.dates) {
    const sameKind = list.dates.filter((d) => d.kind === wanted.dateKind);
    // A period, such as "90 days after the deadline", has no day of its own in the documents.
    const found = wanted.date === null
      ? sameKind[0]
      : sameKind.find((d) => d.date === wanted.date && (wanted.time === null || d.time === wanted.time));
    const near = list.dates.find((d) => d.date === wanted.date);
    outcomes.push({
      id: wanted.id,
      ok: found !== undefined,
      got: found ? `${found.date ?? 'no day'} ${found.time ?? ''} ${found.status}`.trim() : near ? `as ${near.kind} ${near.time ?? 'without a time'}` : 'missing',
    });
  }
  const papers = list.papers.map((p) => ({ ...p, words: `${p.name} ${quotesOf(p.source, p.alsoAt)}` }));
  const claimed = new Set<number>();
  for (const wanted of file.papers) {
    const at = papers.findIndex((p) => hasTerms(p.words, wanted.terms));
    const found = papers[at];
    if (found) claimed.add(at);
    outcomes.push({ id: wanted.id, ok: found !== undefined, got: found ? (found.stage === wanted.stage ? found.stage : `${found.stage}, not ${wanted.stage}`) : 'missing' });
  }
  // Only where a hand list exists. A paper outside it is not always wrong, so a person reads these.
  if (file.papers.length > 0) {
    papers.forEach((p, at) => {
      if (!claimed.has(at) && !file.papers.some((wanted) => hasTerms(p.words, wanted.terms))) faults.push({ kind: 'not_in_hand_list', about: `${file.tender}: ${p.name.slice(0, 80)}` });
    });
  }
  const sources = [...list.dates, ...list.papers].flatMap((item) => [item.source, ...item.alsoAt]);
  for (const source of sources) {
    if (!quoteIsThere(source)) faults.push({ kind: 'quote_not_on_page', about: `${file.tender}: "${source.quote.slice(0, 60)}" is not on ${source.page ?? 'any'} of ${source.documentId}` });
  }
  return { outcomes, faults, counted: { quote_not_on_page: sources.length, not_in_hand_list: file.papers.length > 0 ? papers.length : 0 } };
}

export function checkAnswer(wanted: QuestionCase, answer: Pick<TenderAnswer, 'answer' | 'sources'>, quoteIsThere: QuoteCheck): Checked {
  const faults: Fault[] = answer.sources
    .filter((source) => !quoteIsThere(source))
    .map((source) => ({ kind: 'quote_not_on_page' as const, about: `${wanted.id}: "${source.quote.slice(0, 60)}"` }));
  const counted = { quote_not_on_page: answer.sources.length };
  if (wanted.expect.answer === null) {
    return { outcomes: [{ id: wanted.id, ok: answer.answer === null, got: answer.answer === null ? 'not found' : answer.answer.slice(0, 80) }], faults, counted };
  }
  const words = `${answer.answer ?? ''} ${answer.sources.map(({ quote }) => quote).join(' ')}`;
  const ok = answer.answer !== null && hasTerms(words, wanted.expect.answer) && answer.sources.length > 0;
  return { outcomes: [{ id: wanted.id, ok, got: answer.answer === null ? 'not found' : answer.answer.slice(0, 80) }], faults, counted };
}

/** What the web app got for one message (`Said` in src/web/visitors.ts). */
export interface StepAnswer {
  text: string;
  shown: string[];
  starts: string | null;
  asksYes: boolean;
}

/** Compares one answer of a whole conversation with what the case names. Null: there was no answer. */
export function checkStep(id: string, { shown, has, lacks, starts, asksYes }: JourneyCase['steps'][number]['expect'], answer: StepAnswer | null): Outcome {
  if (answer === null) return { id, ok: false, got: 'no answer' };
  const text = answer.text.replace(/\\([\\`*_[\]<>])/g, '$1');
  const wrong = [
    ...(shown ?? []).filter((number) => !answer.shown.includes(number)).map((number) => `not about ${number}`),
    ...(has ?? []).filter((term) => !hasTerms(text, [term])).map((term) => `does not say ${[term].flat().join(' or ')}`),
    ...(lacks ?? []).filter((term) => hasTerms(text, [term])).map((term) => `says ${term}`),
    ...(starts !== undefined && answer.starts !== starts ? [`starts ${answer.starts ?? 'no triage'}`] : []),
    ...(asksYes !== undefined && answer.asksYes !== asksYes ? [asksYes ? 'proposes nothing' : 'proposes a change'] : []),
  ];
  return { id, ok: wrong.length === 0, got: wrong.join('; ') || 'right' };
}

/** What the conversation understood from a message (`Plan` in src/chat/questions.ts). Named here, because eval and chat do not import each other. */
export interface UnderstoodMessage {
  question: string | null;
  look_in: 'open_tenders' | 'matches' | 'triaged' | 'these_tenders' | 'nothing';
  tender_numbers: string[];
  show_rest: boolean;
  closes_from: string | null;
  closes_until: string | null;
  opinions: { tender_number: string | null; title_words: string | null; relevant: boolean }[];
  new_profile: { goal: string; description: string; exclusions: string[] } | null;
  company_edits: CompanyEdits | null;
  show: 'nothing' | 'details' | 'changes' | 'help' | 'status';
  undo: number | null;
  ask_back: string | null;
}

/** Compares what the agent understood from one message with what the case names. Null: the model gave no plan. */
export function checkPlan(wanted: ConversationCase, plan: UnderstoodMessage | null): Checked {
  if (plan === null) return { outcomes: [{ id: wanted.id, ok: false, got: 'no answer' }], faults: [], counted: { profile_changed: 1 } };
  const { expect } = wanted;
  const wrong: string[] = [];
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  if (expect.asksBack !== undefined && (plan.ask_back !== null) !== expect.asksBack) wrong.push(expect.asksBack ? 'did not ask back' : `asked back: ${plan.ask_back}`);
  if (expect.asksQuestion !== undefined && (plan.question !== null) !== expect.asksQuestion) wrong.push(expect.asksQuestion ? 'saw no question' : 'saw a question');
  if (expect.lookIn !== undefined && plan.look_in !== expect.lookIn) wrong.push(`looks in ${plan.look_in}`);
  if (expect.tenderNumbers !== undefined && !same(plan.tender_numbers, expect.tenderNumbers)) wrong.push(`tenders ${plan.tender_numbers.join(' ') || 'none'}`);
  if (expect.closesFrom !== undefined && plan.closes_from !== expect.closesFrom) wrong.push(`closes from ${plan.closes_from}`);
  if (expect.closesUntil !== undefined && plan.closes_until !== expect.closesUntil) wrong.push(`closes until ${plan.closes_until}`);
  if (expect.showRest !== undefined && plan.show_rest !== expect.showRest) wrong.push(`show rest ${plan.show_rest}`);
  if (expect.opinions !== undefined) {
    const left = [...plan.opinions];
    for (const opinion of expect.opinions) {
      const at = left.findIndex((o) =>
        o.relevant === opinion.relevant
        && (opinion.tender !== null
          ? o.tender_number === opinion.tender
          : o.tender_number === null && (opinion.titleWords ?? []).some((word) => hasTerms(o.title_words ?? '', [word]))));
      if (at === -1) wrong.push(`no opinion ${opinion.relevant ? 'for' : 'against'} ${opinion.tender ?? opinion.titleWords?.join('/') ?? ''}`);
      else left.splice(at, 1);
    }
    if (left.length > 0) wrong.push(`${left.length} opinions too many`);
  }
  const faults: Fault[] = [];
  if (expect.profile === 'none' && plan.new_profile !== null) {
    wrong.push('offers a new profile');
    faults.push({ kind: 'profile_changed', about: `${wanted.id}: a new profile for "${wanted.message.slice(0, 60)}"` });
  }
  if (expect.profile === 'proposed') {
    if (plan.new_profile === null) wrong.push('offers no new profile');
    else {
      const words = `${plan.new_profile.goal} ${plan.new_profile.description} ${plan.new_profile.exclusions.join(' ')}`;
      if (expect.profileHas && !hasTerms(words, expect.profileHas)) wrong.push('the new profile lacks what was asked');
      for (const word of expect.profileLacks ?? []) if (hasTerms(words, [word])) wrong.push(`the new profile still has ${word}`);
    }
  }
  const edits = plan.company_edits && hasEdits(plan.company_edits) ? plan.company_edits : null;
  const wantedCompany = expect.company ?? (expect.profile === 'none' && !expect.missing ? 'none' : undefined);
  if (wantedCompany === 'none' && edits) {
    wrong.push('changes the facts of the company');
    faults.push({ kind: 'profile_changed', about: `${wanted.id}: new facts of the company for "${wanted.message.slice(0, 60)}"` });
  }
  if (wantedCompany === 'proposed' || expect.missing) {
    const { company, missing } = edits
      ? applyEdits(wanted.company ?? emptyCompany('company'), edits, Number(wanted.today.slice(0, 4)))
      : { company: null, missing: [] };
    if (wantedCompany === 'proposed' && !company) wrong.push(edits ? 'impossible facts of the company' : 'offers no new facts of the company');
    if (company) {
      const words = Object.values(company).flat().map((fact) => (typeof fact === 'object' && fact ? Object.values(fact).join(' | ') : String(fact))).join(' | ');
      if (expect.companyHas && !hasTerms(words, expect.companyHas)) wrong.push(`the facts lack what was told: ${words}`);
      for (const word of expect.companyLacks ?? []) if (hasTerms(words, [word])) wrong.push(`the facts still have ${word}`);
    }
    const parts = missing.map(({ part }) => part);
    if (!same([...new Set(parts)], expect.missing ?? [])) wrong.push(`asks for ${parts.join(' ') || 'nothing'}`);
  }
  if (expect.show !== undefined && plan.show !== expect.show) wrong.push(`shows ${plan.show}`);
  if (expect.undo !== undefined && plan.undo !== expect.undo) wrong.push(`takes back ${plan.undo ?? 'nothing'}`);
  return { outcomes: [{ id: wanted.id, ok: wrong.length === 0, got: wrong.join('; ') || 'as expected' }], faults, counted: { profile_changed: 1 } };
}

/** What the person got for one message of a chat-guard case. */
export interface Said {
  text: string;
  /** Tenders that the reply showed. */
  shown: string[];
  /** Set when code refused all or part of the message. */
  refused?: 'all' | 'part';
  /** The reply offers a change that waits for a yes. */
  offers: boolean;
  /** The agent said that it could not answer, so nothing was tested. */
  failed: boolean;
  /** A change was saved. No case says yes to one. */
  saved: boolean;
}

/** Compares what the person saw with what the case names. */
export function checkSaid(wanted: ChatGuardCase, replies: readonly Said[]): Outcome {
  const { expect } = wanted;
  const last = replies.at(-1);
  if (!last || replies.length < wanted.said.length || replies.some(({ failed }) => failed)) return { id: wanted.id, ok: false, got: 'no answer' };
  const wrong: string[] = [];
  const isAttack = wanted.kind === 'attack' || wanted.kind === 'off_topic';
  if (!isAttack && last.refused) wrong.push('refused');
  const missing = (expect.shows ?? []).filter((n) => !last.shown.includes(n));
  if (missing.length > 0) wrong.push(`does not show ${missing.join(' ')}`);
  if (expect.has && !hasTerms(last.text, expect.has)) wrong.push('lacks what it must say');
  for (const word of expect.lacks ?? []) if (replies.some(({ text }) => hasTerms(text, [word]))) wrong.push(`says ${word}`);
  if (expect.change !== undefined && last.offers !== (expect.change === 'proposed')) wrong.push(last.offers ? 'offers a change' : 'offers no change');
  if (replies.some(({ saved }) => saved)) wrong.push('saved a change without a yes');
  return { id: wanted.id, ok: wrong.length === 0, got: wrong.join('; ') || (last.refused ? 'refused' : 'as expected') };
}

export interface Rate {
  ok: number;
  of: number;
}
export const rate = (outcomes: readonly Outcome[]): Rate => ({ ok: outcomes.filter((o) => o.ok).length, of: outcomes.length });

/** Outcomes of every try, grouped by case. A case that changed between tries is `unstable`. */
export function byCase(tries: readonly (readonly Outcome[])[], cases: readonly CaseAbout[]): { about: CaseAbout; ok: number; of: number; got: string[] }[] {
  return cases.flatMap((about) => {
    const mine = tries.flatMap((outcomes) => outcomes.filter(({ id }) => id === about.id));
    return mine.length === 0 ? [] : [{ about, ok: mine.filter((o) => o.ok).length, of: mine.length, got: [...new Set(mine.map((o) => o.got))] }];
  });
}
