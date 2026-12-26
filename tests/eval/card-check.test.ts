import { describe, expect, it } from 'vitest';
import { MEMORY_OF_RUNS } from '../../src/eval/ask.ts';
import type { CardFile } from '../../src/eval/cases.ts';
import { checkCard } from '../../src/eval/checks.ts';
import { openDatabase } from '../../src/store/database.ts';
import type { Card } from '../../src/tender/card.ts';

const about = { tests: 'x', kind: 'typical', truth: 'document', split: 'open' } as const;
const source = { documentId: 'd1', page: 1, quote: 'מחזור של 500,000 ש"ח' };

function cardWith(status: string): Card {
  const condition = { requirement: 'מחזור שנתי', status, group: 'money', source, alsoAt: [] };
  return { conditions: [condition], criteria: [], risks: [], unmatchedChanges: [], unreadDocuments: [], pagesToCheck: [] } as unknown as Card;
}

function fileWith(conditionsPublished: boolean, statuses: string[]): CardFile {
  const conditions = statuses.map((status, at) => ({ ...about, id: `c${at}`, terms: ['500,000'], status }));
  return { tender: '4000000001', conditionsPublished, remarks: [], conditions, unreadable: [] } as unknown as CardFile;
}

describe('checkCard', () => {
  it('counts one wrong "met" for one condition of the card, whatever points at it', () => {
    const { faults, counted } = checkCard(fileWith(false, ['unknown', 'unknown']), cardWith('met'), () => true);
    expect(faults.filter(({ kind }) => kind === 'wrong_met')).toHaveLength(1);
    expect(counted.wrong_met).toBe(1);
  });

  it('accepts a "met" that the case agrees with', () => {
    expect(checkCard(fileWith(true, ['met']), cardWith('met'), () => true).faults).toEqual([]);
  });

  it('reports a quote that is not on its page', () => {
    expect(checkCard(fileWith(true, ['met']), cardWith('met'), () => false).faults.map(({ kind }) => kind)).toEqual(['quote_not_on_page']);
  });
});

describe('the memory of runs that the flow eval clears', () => {
  const db = openDatabase(':memory:');
  const pointsAt = (table: string) =>
    (db.pragma(`foreign_key_list(${table})`) as { table: string }[]).map((key) => key.table).filter((other) => other !== table);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(({ name }) => name);

  it('clears a table before the table that it points at', () => {
    for (const [at, table] of MEMORY_OF_RUNS.entries()) {
      for (const other of pointsAt(table).filter((name) => MEMORY_OF_RUNS.includes(name))) {
        expect(MEMORY_OF_RUNS.indexOf(other), `${table} points at ${other}`).toBeGreaterThan(at);
      }
    }
  });

  it('clears every table that points at a cleared table', () => {
    for (const table of tables.filter((name) => !MEMORY_OF_RUNS.includes(name))) {
      expect(pointsAt(table).filter((other) => MEMORY_OF_RUNS.includes(other)), `${table} is not cleared`).toEqual([]);
    }
  });
});
