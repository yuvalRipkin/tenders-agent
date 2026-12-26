import { describe, expect, it } from 'vitest';
import { emptyCompany, isEmptyCompany, loadCompany } from '../../src/company.ts';
import { applyEdits, hasEdits } from '../../src/models/company-edits.ts';
import { edits } from '../helpers/model.ts';

const company = loadCompany('companies/example.json');
const apply = (parts: object, before = company) => applyEdits(before, edits(parts), 2026);
const CLINIC = { customer: 'מרפאה', customer_type: 'חברה פרטית', from_year: 2025, to_year: 2026, goes_on: null, nis: 400_000, description: 'אתר לזימון תורים' };

describe('applyEdits', () => {
  it('adds, changes and removes facts, and leaves the others exactly as they were', () => {
    const { company: after, missing } = apply({
      founded_year: 2017,
      turnover: [{ year: 2025, nis: 4_000_000 }, { year: 2023, nis: null }, { year: 2022, nis: 1_000_000 }],
      staff: [{ number: 1, item: { role: 'מפתחי תוכנה', count: 9, detail: null } }, { number: null, item: { role: 'בודקי תוכנה', count: 2, detail: 'שלוש שנות ניסיון' } }],
      certificates: [{ number: null, item: 'ISO 27001' }],
      projects: [{ number: 2, item: null }, { number: null, item: CLINIC }],
      other: [{ number: 3, item: null }],
    });
    expect(missing).toEqual([]);
    expect(after).toEqual({
      ...company,
      foundedYear: 2017,
      turnover: [{ year: 2022, nis: 1_000_000 }, { year: 2024, nis: 3_100_000 }, { year: 2025, nis: 4_000_000 }],
      // The detail was not named, so it stays.
      staff: [{ ...company.staff[0], count: 9 }, company.staff[1], company.staff[2], { role: 'בודקי תוכנה', count: 2, detail: 'שלוש שנות ניסיון' }],
      certificates: ['ISO 9001', 'ISO 27001'],
      projects: [company.projects[0], { customer: 'מרפאה', customerType: 'חברה פרטית', fromYear: 2025, toYear: 2026, nis: 400_000, description: 'אתר לזימון תורים' }],
      other: company.other.slice(0, 2),
    });
  });

  it('never assumes that a project goes on, and can say that one does', () => {
    const old = company.projects[0]!;
    const added = (parts: object) => apply({ projects: [{ number: null, item: { ...CLINIC, to_year: null, ...parts } }] });
    expect(added({}).missing).toEqual([{ part: 'project_end', about: 'מרפאה' }]);
    expect(added({}).company).toEqual(company);
    expect(added({ goes_on: true }).company?.projects.at(-1)).toMatchObject({ fromYear: 2025, toYear: null });
    const none = { customer: null, customer_type: null, from_year: null, to_year: null, goes_on: null, nis: null, description: null };
    const changed = (parts: object) => apply({ projects: [{ number: 1, item: { ...none, ...parts } }] }).company?.projects[0];
    expect(changed({ goes_on: true })).toEqual({ ...old, toYear: null });
    expect(changed({ nis: 700_000 })).toEqual({ ...old, nis: 700_000 });
  });

  it('asks for the year of a turnover, and can remove the founding year', () => {
    const { company: after, missing } = apply({ founded_year: 0, turnover: [{ year: null, nis: 5_000_000 }] });
    expect(missing).toEqual([{ part: 'turnover_year', about: '5,000,000' }]);
    expect(after).toEqual({ ...company, foundedYear: null });
  });

  it('names what is missing, and saves only the whole facts', () => {
    const { company: after, missing } = apply({
      staff: [{ number: null, item: { role: 'בודקי תוכנה', count: null, detail: null } }],
      certificates: [{ number: null, item: 'ISO 27001' }],
      projects: [{ number: null, item: { ...CLINIC, from_year: null, to_year: null } }, { number: null, item: { ...CLINIC, customer: null, customer_type: null } }],
    }, emptyCompany('p'));
    expect(missing).toEqual([
      { part: 'staff_count', about: 'בודקי תוכנה' }, { part: 'project_years', about: 'מרפאה' }, { part: 'project_customer', about: 'אתר לזימון תורים' },
    ]);
    expect(after).toEqual({ ...emptyCompany('p'), certificates: ['ISO 27001'] });
  });

  it.each([
    ['a turnover of a year to come', { turnover: [{ year: 2027, nis: 1 }] }],
    ['a turnover below zero', { turnover: [{ year: 2025, nis: -1 }] }],
    ['a founding year to come', { founded_year: 2030 }],
    ['a project that ends before it starts', { projects: [{ number: null, item: { ...CLINIC, to_year: 2024 } }] }],
    ['fewer than no employees', { staff: [{ number: null, item: { role: 'x', count: -1, detail: null } }] }],
    ['too much text', { other: Array.from({ length: 50 }, (_, i) => ({ number: null, item: `${i} ${'א'.repeat(290)}` })) }],
  ])('refuses %s', (_, parts) => {
    expect(apply(parts).company).toBeNull();
  });

  it('changes nothing for a fact that is written already, a number that is not there, or empty text', () => {
    const { company: after } = apply({ certificates: [{ number: null, item: 'ISO 9001' }, { number: 9, item: null }, { number: null, item: ' ' }] });
    expect(after).toEqual(company);
  });
});

it('hasEdits tells empty edits from others', () => {
  expect(hasEdits(edits())).toBe(false);
  expect(hasEdits(edits({ other: [{ number: 1, item: null }] }))).toBe(true);
});

it('isEmptyCompany is true only when nothing is known', () => {
  expect(isEmptyCompany(emptyCompany('p'))).toBe(true);
  expect(isEmptyCompany({ ...emptyCompany('p'), certificates: ['ISO 9001'] })).toBe(false);
});
