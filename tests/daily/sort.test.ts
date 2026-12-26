import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sortTenders } from '../../src/daily/sort.ts';
import { createLogger } from '../../src/log.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { FakeModel } from '../helpers/model.ts';
import { details, NOW, tender } from '../helpers/tenders.ts';

let db: Database.Database;
let store: Store;
let model: FakeModel;
beforeEach(() => {
  db = openDatabase(':memory:');
  store = new Store(db);
  model = new FakeModel();
});
afterEach(() => db.close());

const log = createLogger();
log.level = 'silent';
const sort = (maxCostUsd?: number) =>
  sortTenders({ store, connect: model.connect, now: () => NOW, log, ...(maxCostUsd === undefined ? {} : { maxCostUsd }) });
const answer = (types: Record<string, string[]>) => ({ sorted: Object.entries(types).map(([publicationNumber, t]) => ({ publicationNumber, types: t })) });
const asked = () => model.asked.map(({ input }) => (input['tenders'] as { publicationNumber: string }[]).map((t) => t.publicationNumber));
/** The provider answers 400 to the calls that `when` picks. */
const refusing = (when: (call: number) => boolean): typeof model.connect => (onRequest) => {
  const ask = model.connect(onRequest);
  let call = 0;
  return async (question) => {
    call += 1;
    if (when(call)) throw Object.assign(new Error('refused'), { status: 400 });
    return ask(question);
  };
};

describe('sortTenders', () => {
  it('sorts each open tender once, and a tender that cannot be bid on never', async () => {
    store.tenders.saveList([tender('1'), tender('2'), tender('3', { status: 'closed' }), tender('4', { deadline: '2026-01-01T00:00:00.000Z' })], true, NOW);
    model.answers.push(answer({ 1: ['software', 'it'], 2: [] }));
    expect(await sort()).toMatchObject({ sorted: 2, left: 0 });
    expect(asked().flat().sort()).toEqual(['1', '2']);
    expect(store.types.all()).toEqual(new Map([['1', ['software', 'it']], ['2', []]]));
    expect(await sort()).toEqual({ sorted: 0, left: 0, costUsd: 0 });
  });

  it('sorts again when the title or the topics changed, and not for a new deadline', async () => {
    store.tenders.saveList([tender('1'), tender('2')], true, NOW);
    model.answers.push(answer({ 1: ['software'], 2: ['food'] }));
    await sort();
    store.tenders.saveList([tender('1', { deadline: '2027-02-28T10:00:00.000Z' }), tender('2')], true, NOW);
    expect((await sort()).sorted).toBe(0);
    store.tenders.savePage({ ...details('2'), topics: ['מזון'] }, NOW);
    model.answers.push(answer({ 2: ['food'] }));
    expect((await sort()).sorted).toBe(1);
    expect(asked()).toHaveLength(2);
    expect(asked()[1]).toEqual(['2']);
  });

  it('keeps at most three types, each once, and no tender that was not asked about', async () => {
    store.tenders.saveList([tender('1')], true, NOW);
    model.answers.push(answer({ 1: ['food', 'food', 'goods', 'transport', 'energy'], 99: ['food'] }));
    await sort();
    expect(store.types.all()).toEqual(new Map([['1', ['food', 'goods', 'transport']]]));
  });

  it('leaves a tender that the model left out for the next time', async () => {
    store.tenders.saveList([tender('1'), tender('2')], true, NOW);
    model.answers.push(answer({ 1: ['food'] }));
    expect(await sort()).toMatchObject({ sorted: 1, left: 1 });
    expect(store.types.toSort(NOW).map((t) => t.publicationNumber)).toEqual(['2']);
  });

  it('sends nothing that could pass its budget', async () => {
    store.tenders.saveList([tender('1')], true, NOW);
    expect(await sort(0.000001)).toEqual({ sorted: 0, left: 1, costUsd: 0 });
    expect(model.asked).toEqual([]);
  });

  it('keeps what it paid for when a later request fails', async () => {
    store.tenders.saveList(Array.from({ length: 12 }, (_, i) => tender(String(100 + i))), true, NOW);
    const first = store.types.toSort(NOW).slice(0, 10).map((t) => t.publicationNumber);
    model.answers.push(answer(Object.fromEntries(first.map((n) => [n, ['food']]))), new Error('no answer'));
    await expect(sort()).rejects.toThrow();
    expect([...store.types.all().keys()].sort()).toEqual([...first].sort());
  });

  it('asks about the others when the provider refuses one tender', async () => {
    store.tenders.saveList([tender('1'), tender('2')], true, NOW);
    const [first, second] = store.types.toSort(NOW).map((t) => t.publicationNumber);
    // The batch, then the first tender alone.
    model.answers.push(answer({ [second!]: ['food'] }));
    expect(await sortTenders({ store, connect: refusing((call) => call <= 2), now: () => NOW, log })).toMatchObject({ sorted: 1, left: 1 });
    expect(store.types.all().has(first!)).toBe(false);
  });

  it('asks one by one after a paid answer that cannot be used', async () => {
    store.tenders.saveList([tender('1'), tender('2')], true, NOW);
    const [first, second] = store.types.toSort(NOW).map((t) => t.publicationNumber);
    model.answers.push({ refusal: 'no' }, answer({ [first!]: ['food'] }), { refusal: 'no' });
    const result = await sort();
    expect(result).toMatchObject({ sorted: 1, left: 1 });
    expect(result.costUsd).toBeGreaterThan(0);
    expect(asked()).toEqual([[first, second], [first], [second]]);
  });

  it('fails when the provider refuses everything, because then a setting is wrong', async () => {
    store.tenders.saveList(Array.from({ length: 12 }, (_, i) => tender(String(100 + i))), true, NOW);
    let calls = 0;
    const connect = refusing(() => { calls += 1; return true; });
    await expect(sortTenders({ store, connect, now: () => NOW, log })).rejects.toThrow('refused');
    expect(calls).toBe(4);
  });
});
