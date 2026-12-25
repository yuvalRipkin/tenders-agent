import { describe, expect, it } from 'vitest';
import { filterTenders } from '../../src/tender/filter.ts';
import type { Tender, TenderStatus } from '../../src/tender/tender.ts';
import { NOW, tender } from '../helpers/tenders.ts';

const run = (tenders: Tender[], rules: { exclusions?: string[]; decided?: string[] } = {}) => {
  const result = filterTenders(tenders, {
    now: NOW,
    exclusions: rules.exclusions ?? [],
    decided: new Set(rules.decided),
  });
  return { kept: result.kept.map((t) => t.publicationNumber), removed: result.removed };
};

describe('filterTenders', () => {
  it.each<[TenderStatus, boolean]>([
    ['open', true],
    ['being_updated', true],
    ['upcoming', false],
    ['deadline_passed', false],
    ['closed', false],
    ['cancelled', false],
    ['contract_active', false],
    ['contract_ended', false],
    ['unknown', false],
  ])('status %s: kept is %s', (status, kept) => {
    expect(run([tender('1', { status })])).toEqual(
      kept ? { kept: ['1'], removed: {} } : { kept: [], removed: { not_open: 1 } },
    );
  });

  it('removes a tender with no deadline, an unreadable one, or one that is now or earlier', () => {
    const result = run([
      tender('1', { deadline: null }),
      tender('2', { deadline: 'soon' }),
      tender('3', { deadline: NOW.toISOString() }),
      tender('4', { deadline: '2026-12-26T05:01:00.000Z' }),
    ]);
    expect(result).toEqual({ kept: ['4'], removed: { no_deadline: 1, deadline_passed: 2 } });
  });

  it('removes a tender that an earlier run decided on', () => {
    expect(run([tender('1'), tender('2')], { decided: ['1'] })).toEqual({
      kept: ['2'],
      removed: { already_decided: 1 },
    });
  });

  it('matches exclusions whatever the case, spacing and kind of quotation mark', () => {
    const result = run(
      [
        tender('1', { title: 'אספקת  ציוד מחשוב' }),
        tender('2', { title: 'שירותי יח״צ' }),
        tender('3', { title: 'Supply of LAPTOPS' }),
        tender('4', { title: 'פיתוח תוכנה' }),
        tender('5', { title: "שירותי יח''צ" }),
        tender('6', { title: 'גיוס כח־אדם' }),
        tender('7', { title: 'גיוס כח\u200f-אדם' }),
      ],
      { exclusions: ['אספקת ציוד', 'יח"צ', 'laptops', 'כח-אדם', ' '] },
    );
    expect(result).toEqual({ kept: ['4'], removed: { excluded: 6 } });
  });
});
