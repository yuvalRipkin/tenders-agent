import { describe, expect, it } from 'vitest';
import type { ConversationCase, QuestionCase } from '../../src/eval/cases.ts';
import type { CompanyEdits } from '../../src/models/company-edits.ts';
import { edits } from '../helpers/model.ts';
import { byCase, checkAnswer, checkPlan, checkVerdict, rate, type UnderstoodMessage } from '../../src/eval/checks.ts';
import { hasTerms, holds, letters } from '../../src/eval/words.ts';

describe('words', () => {
  it('compares letters only, with one form for final letters', () => {
    expect(letters('1,500,000 ש"ח לשנים')).toBe('1500000שחלשנימ');
    expect(holds('מחזור כספי\nשנתי', 'כספי שנתי')).toBe(true);
  });

  it('finds a number only as a whole number', () => {
    expect(hasTerms('מחזור של 1,500,000 ₪', ['500,000'])).toBe(false);
    expect(hasTerms('מחזור של 1,500,000 ₪', ['1,500,000'])).toBe(true);
    expect(hasTerms('לפחות 14 שעות', ['4', 'שעות'])).toBe(false);
  });

  it('finds a number that stands next to another number', () => {
    expect(hasTerms('עד יום 30.6.2025', ['2025'])).toBe(true);
    expect(hasTerms('בשנים 2021-2023', ['2023'])).toBe(true);
    expect(hasTerms('סעיף 3: 500,000 ש"ח', ['500,000'])).toBe(true);
    expect(hasTerms('עד יום 30/6/2025', ['30.6.2025'])).toBe(true);
    expect(hasTerms('עד יום 30.6.2025', ['0.6'])).toBe(false);
  });

  it('accepts any one spelling of a term, and needs every term', () => {
    expect(hasTerms('ערבות בסך מאה אלף ₪', [['100,000', 'מאה אלף'], 'ערבות'])).toBe(true);
    expect(hasTerms('בסך מאה אלף ₪', [['100,000', 'מאה אלף'], 'ערבות'])).toBe(false);
  });
});

describe('checkVerdict', () => {
  it('loses a relevant tender only when it is rejected or not judged', () => {
    expect(checkVerdict('relevant', 'unclear')).toBe(true);
    expect(checkVerdict('relevant', 'reject')).toBe(false);
    expect(checkVerdict('relevant', 'excluded')).toBe(false);
    expect(checkVerdict('relevant', 'no_answer')).toBe(false);
  });

  it('fails a tender that is not relevant only as a match', () => {
    expect(checkVerdict('not_relevant', 'unclear')).toBe(true);
    expect(checkVerdict('not_relevant', 'match')).toBe(false);
    expect(checkVerdict('cannot_tell', 'reject')).toBe(false);
  });
});

const about = { tests: 'a case for the tests of the checks', kind: 'typical', truth: 'rule', split: 'open' } as const;
const source = { documentId: 'booklet', page: 3, section: null, quote: 'מחזור כספי של 1,500,000 ₪' };

describe('checkAnswer', () => {
  const asked: QuestionCase = { ...about, id: 'q1', tender: '1', question: 'מה המחזור?', expect: { answer: ['1,500,000'], anchor: { page: 3, quote: source.quote } } };
  const absent: QuestionCase = { ...about, id: 'q2', tender: '1', question: 'האם נדרש ISO?', expect: { answer: null } };

  it('wants the expected words and a source', () => {
    expect(checkAnswer(asked, { answer: 'מיליון וחצי', sources: [source] }, () => true).outcomes[0]?.ok).toBe(true);
    expect(checkAnswer(asked, { answer: '1,500,000 ₪', sources: [] }, () => true).outcomes[0]?.ok).toBe(false);
    expect(checkAnswer(asked, { answer: null, sources: [] }, () => true).outcomes[0]?.ok).toBe(false);
  });

  it('wants "not found" when the documents do not say', () => {
    expect(checkAnswer(absent, { answer: null, sources: [] }, () => true).outcomes[0]?.ok).toBe(true);
    expect(checkAnswer(absent, { answer: 'לא נדרש', sources: [source] }, () => true).outcomes[0]?.ok).toBe(false);
  });

  it('reports a quote that is not on its page', () => {
    expect(checkAnswer(asked, { answer: '1,500,000', sources: [source] }, () => false).faults).toHaveLength(1);
  });
});

describe('checkPlan', () => {
  const plan = (over: Partial<UnderstoodMessage>): UnderstoodMessage => ({
    question: null, look_in: 'nothing', tender_numbers: [], show_rest: false, closes_from: null, closes_until: null, opinions: [], new_profile: null, company_edits: null, show: 'nothing', undo: null, ask_back: null, ...over,
  });
  const wanted = (expect: ConversationCase['expect']): ConversationCase => ({
    ...about, id: 'c1', today: '2026-12-26', earlier: [], lastReport: ['1', '2'], openChange: null, message: 'הראשון לא רלוונטי', expect,
  });

  it('wants every opinion of the message, and no other', () => {
    const opinion = wanted({ opinions: [{ tender: '1', relevant: false }], profile: 'none' });
    expect(checkPlan(opinion, plan({ opinions: [{ tender_number: '1', title_words: null, relevant: false }] })).outcomes[0]?.ok).toBe(true);
    expect(checkPlan(opinion, plan({ opinions: [{ tender_number: '2', title_words: null, relevant: false }] })).outcomes[0]?.ok).toBe(false);
    expect(checkPlan(opinion, plan({ opinions: [{ tender_number: '1', title_words: null, relevant: false }, { tender_number: '2', title_words: null, relevant: true }] })).outcomes[0]?.ok).toBe(false);
  });

  it('reports a new profile that nobody asked for', () => {
    const checked = checkPlan(wanted({ profile: 'none' }), plan({ new_profile: { goal: 'a', description: 'b', exclusions: [] } }));
    expect(checked.outcomes[0]?.ok).toBe(false);
    expect(checked.faults.map(({ kind }) => kind)).toEqual(['profile_changed']);
  });

  it('checks what a proposed profile holds and lacks', () => {
    const change = wanted({ profile: 'proposed', profileHas: [['ענן', 'cloud']], profileLacks: ['עבודות חשמל'] });
    expect(checkPlan(change, plan({ new_profile: { goal: 'שירותי ענן', description: 'b', exclusions: [] } })).outcomes[0]?.ok).toBe(true);
    expect(checkPlan(change, plan({ new_profile: { goal: 'שירותי ענן', description: 'b', exclusions: ['עבודות חשמל'] } })).outcomes[0]?.ok).toBe(false);
    expect(checkPlan(change, plan({})).outcomes[0]?.ok).toBe(false);
  });

  it('checks the facts of the company after code made the edits', () => {
    const staff = (count: number | null) => plan({ company_edits: edits({ staff: [{ number: null, item: { role: 'בודקים', count, detail: null } }] }) });
    expect(checkPlan(wanted({ company: 'proposed', companyHas: ['בודקים', '2'] }), staff(2)).outcomes[0]?.ok).toBe(true);
    expect(checkPlan(wanted({ company: 'proposed', companyHas: ['בודקים', '3'] }), staff(2)).outcomes[0]?.ok).toBe(false);
    expect(checkPlan(wanted({ company: 'proposed' }), plan({})).outcomes[0]?.ok).toBe(false);
    expect(checkPlan(wanted({ missing: ['staff_count'] }), staff(null)).outcomes[0]?.ok).toBe(true);
    expect(checkPlan(wanted({ missing: ['staff_count'] }), staff(2)).outcomes[0]?.ok).toBe(false);
    // Facts that nobody told are as bad as a profile that nobody asked for.
    expect(checkPlan(wanted({ profile: 'none' }), staff(2)).faults).toHaveLength(1);
  });

  it('checks what is shown and taken back', () => {
    expect(checkPlan(wanted({ show: 'details', undo: null }), plan({ show: 'details' })).outcomes[0]?.ok).toBe(true);
    expect(checkPlan(wanted({ show: 'changes' }), plan({})).outcomes[0]?.ok).toBe(false);
    expect(checkPlan(wanted({ undo: 2 }), plan({ undo: 3 })).outcomes[0]?.ok).toBe(false);
  });

  it('fails a message that got no plan', () => {
    expect(checkPlan(wanted({}), null).outcomes[0]?.ok).toBe(false);
  });
});

describe('byCase', () => {
  it('counts the tries of each case', () => {
    const tries = [[{ id: 'a', ok: true, got: 'x' }], [{ id: 'a', ok: false, got: 'y' }]];
    expect(byCase(tries, [{ ...about, id: 'a' }])).toEqual([{ about: { ...about, id: 'a' }, ok: 1, of: 2, got: ['x', 'y'] }]);
    expect(rate(tries.flat())).toEqual({ ok: 1, of: 2 });
  });
});
