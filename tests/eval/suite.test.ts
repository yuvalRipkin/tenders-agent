import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Area, listCases, loadArea, stepId } from '../../src/eval/cases.ts';
import { type Answers, isUnder, joinTries, rateOf, readResult, renderArea, RESULT_FILE, scoreArea, TARGETS } from '../../src/eval/suite.ts';

const measure = (scored: ReturnType<typeof scoreArea>, name: string) => scored.measures.find((m) => m.name === name)!;

describe('scoreArea', () => {
  const firstLook = loadArea('first-look').flatMap(({ content }) => content);
  const perfect = (): Answers['first-look'] =>
    Object.fromEntries(firstLook.map((c) => [c.id, { verdict: c.expect === 'relevant' ? 'match' as const : 'reject' as const, reason: '' }]));

  it('gives every measure with a target its target', () => {
    const scored = scoreArea('first-look', perfect());
    expect(scored.outcomes.every(({ ok }) => ok)).toBe(true);
    expect(measure(scored, 'relevant tenders kept').atLeast).toBe(TARGETS['first-look']['relevant tenders kept']);
    expect(measure(scored, 'right verdict').atLeast).toBeNull();
  });

  it('counts a rejected relevant tender as lost, and a wrong alert against the alerts', () => {
    const relevant = firstLook.find((c) => c.expect === 'relevant')!;
    const other = firstLook.find((c) => c.expect === 'not_relevant')!;
    const all = scoreArea('first-look', perfect());
    const scored = scoreArea('first-look', { ...perfect(), [relevant.id]: { verdict: 'reject', reason: '' }, [other.id]: { verdict: 'match', reason: '' } });
    expect(measure(scored, 'relevant tenders kept').good).toBe(measure(all, 'relevant tenders kept').good - 1);
    expect(measure(scored, 'alerts that are relevant').of - measure(scored, 'alerts that are relevant').good).toBe(1);
  });

  it('leaves a case that was not run out of every score', () => {
    const [first] = firstLook;
    const scored = scoreArea('first-look', { [first!.id]: { verdict: 'no_answer', reason: '' } });
    expect(measure(scored, 'right verdict')).toMatchObject({ good: 0, of: 1 });
  });

  it('scores each message of a journey, and the journey only when all are right', () => {
    const journeys = loadArea('journeys').flatMap(({ content }) => content);
    const right = (from: typeof journeys): Answers['journeys'] => Object.fromEntries(from.flatMap((journey) => journey.steps.map(({ expect: wanted }, at) => [stepId(journey, at), {
      text: (wanted.has ?? []).map((term) => [term].flat()[0]).join(' '), shown: wanted.shown ?? [], starts: wanted.starts ?? null, asksYes: wanted.asksYes ?? false,
    }])));
    const all = scoreArea('journeys', right(journeys));
    expect(all.outcomes.filter(({ ok }) => !ok)).toEqual([]);
    const scored = scoreArea('journeys', { ...right(journeys), [stepId(journeys[0]!, 1)]: { text: '', shown: [], starts: null, asksYes: false } });
    expect(measure(scored, 'steps right').good).toBe(measure(all, 'steps right').good - 1);
    expect(measure(scored, 'journeys right to the end').good).toBe(journeys.length - 1);
  });

  it('reports a reason that code withheld', () => {
    const [first] = firstLook;
    const scored = scoreArea('first-look', { [first!.id]: { verdict: 'unclear', reason: '', problem: 'withheld' } });
    expect(scored.faults.map(({ kind }) => kind)).toEqual(['stated_condition']);
    expect(measure(scored, 'reasons without an unread condition').good).toBe(firstLook.length - 1);
  });

  it('scores a run of the whole flow by what it showed, asked and repeated', () => {
    const cases = loadArea('flow').flatMap(({ content }) => content);
    const numbers = (expect: string) => cases.filter((c) => c.expect === expect).map((c) => c.tender.publicationNumber);
    const good: Answers['flow'] = { reported: numbers('shown'), matches: numbers('shown'), asked: [...numbers('shown'), ...numbers('not_shown')], repeated: [], costUsd: 0.03, seconds: 1 };
    expect(scoreArea('flow', good).measures.every((m) => m.good === m.of)).toBe(true);
    const [excluded] = numbers('never_asked');
    const bad = scoreArea('flow', { ...good, asked: [...good.asked, excluded!], repeated: [good.reported[0]!], costUsd: 0.2 });
    expect(bad.measures.filter((m) => m.good < m.of).map((m) => m.name)).toEqual(['removed by code', 'nothing shown twice', 'both runs within 5 cents']);
  });

  it('fails every case of a tool that failed, and counts none of its quotes', () => {
    const content = loadArea('card')[0]!.content;
    const scored = scoreArea('card', { [content.tender]: { failed: 'the service is down' } });
    expect(scored.outcomes.filter(({ got }) => got.startsWith('failed'))).toHaveLength(content.conditions.length + content.unreadable.length);
    expect(measure(scored, 'quotes on their page').of).toBe(0);
  });

  it('scores the main type of a tender only, and keeps cases that nobody checked out of the target', () => {
    const cases = loadArea('types').flatMap(({ content }) => content);
    const one = cases.find((c) => c.truth === 'unchecked' && c.expect.length === 1)!;
    const none = cases.find((c) => c.expect.length === 0)!;
    const other = one.expect[0] === 'food' ? 'goods' : 'food';
    const okOf = (answers: Answers['types'], id: string) => scoreArea('types', answers).outcomes.find((o) => o.id === id)?.ok;
    expect(okOf({ [one.id]: [one.expect[0]!, other] }, one.id)).toBe(true);
    expect(okOf({ [one.id]: [other, one.expect[0]!] }, one.id)).toBe(false);
    expect(okOf({ [one.id]: null }, one.id)).toBe(false);
    expect(okOf({ [none.id]: [] }, none.id)).toBe(true);
    expect(measure(scoreArea('types', { [one.id]: [other] }), 'right main type').of).toBe(0);
  });

  it('fails a message that got no plan', () => {
    const [first] = loadArea('conversation').flatMap(({ content }) => content);
    expect(scoreArea('conversation', { [first!.id]: null }).outcomes.find(({ id }) => id === first!.id)?.ok).toBe(false);
  });
});

describe('joinTries', () => {
  const firstLook = loadArea('first-look').flatMap(({ content }) => content);
  const relevant = firstLook.find((c) => c.expect === 'relevant')!;
  const tries = (['match', 'reject'] as const).map((verdict) => scoreArea('first-look', { [relevant.id]: { verdict, reason: '' } }));
  const joined = joinTries(tries, 0.01, 2);

  it('keeps the numbers of each try, so that the spread shows', () => {
    const kept = joined.measures.find((m) => m.name === 'relevant tenders kept')!;
    expect(kept).toMatchObject({ good: [1, 0], of: [1, 1] });
    expect(rateOf(kept)).toEqual({ good: 1, of: 2, lowest: 0, highest: 1 });
    expect(isUnder(kept)).toBe(true);
    expect(joined.cases[relevant.id]).toEqual({ ok: 1, got: ['match', 'reject'] });
  });

  it('shows what got worse since the last run', () => {
    const before = joinTries([tries[0]!], 0, 0);
    const now = joinTries([tries[1]!], 0, 0);
    expect(renderArea('first-look', now, before)).toContain(`Got worse since the last run (1):\n- ${relevant.id}`);
    expect(renderArea('first-look', before, now)).toContain('Got better since the last run (1)');
  });

  it('lists a wrong hidden case by number only', () => {
    const hidden = firstLook.find((c) => c.split === 'hidden')!;
    const wrong = hidden.expect === 'relevant' ? 'reject' as const : 'match' as const;
    const text = renderArea('first-look', joinTries([scoreArea('first-look', { [hidden.id]: { verdict: wrong, reason: '' } })], 0, 0), undefined);
    expect(text).toContain('Wrong among the hidden cases: 1');
    expect(text).not.toContain(hidden.id);
  });

  it('counts a hidden case that got worse or better, and does not name it', () => {
    const hidden = firstLook.find((c) => c.split === 'hidden')!;
    const [right, wrong] = hidden.expect === 'relevant' ? (['match', 'reject'] as const) : (['reject', 'match'] as const);
    const of = (verdict: 'match' | 'reject') => joinTries([scoreArea('first-look', { [hidden.id]: { verdict, reason: '' } })], 0, 0);
    const worse = renderArea('first-look', of(wrong), of(right));
    expect(worse).toContain('Got worse since the last run (1):\n- 1 hidden case, not listed');
    expect(worse).not.toContain(hidden.id);
    const better = renderArea('first-look', of(right), of(wrong));
    expect(better).toContain('Got better since the last run (1):\n- 1 hidden case, not listed');
    expect(better).not.toContain(hidden.id);
  });
});

describe.runIf(existsSync(RESULT_FILE))('the saved result', () => {
  it('names only cases and measures that exist', () => {
    for (const [area, result] of Object.entries(readResult().areas)) {
      const ids = new Set(listCases(area as Area).map(({ id }) => id));
      expect(Object.keys(result.cases).filter((id) => !ids.has(id)), area).toEqual([]);
      for (const { name, atLeast } of result.measures) expect(atLeast, `${area}: ${name}`).toBe(TARGETS[area as Area][name] ?? null);
    }
  });
});
