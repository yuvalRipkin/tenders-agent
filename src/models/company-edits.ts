import { z } from 'zod';
import { CompanySchema, type Company } from '../company.ts';
import { outsideText } from '../text.ts';

/**
 * `number` names a fact of the list that was shown, and null adds one. A null `item` removes the fact. A null
 * part of an item means that the person did not say it.
 */
const listOf = <T extends z.ZodType>(item: T) => z.array(z.object({ number: z.int().nullable(), item: item.nullable() }));

/** What a model may answer about the facts of a company: only what changes, so that code keeps the rest as it is. */
export const CompanyEditsSchema = z.object({
  founded_year: z.int().nullable().describe('0 removes it. Null: nothing was said'),
  turnover: z.array(z.object({ year: z.int().nullable(), nis: z.number().nullable().describe('In whole shekels. Null removes the year') })),
  staff: listOf(z.object({ role: z.string(), count: z.int().nullable(), detail: z.string().nullable() })),
  certificates: listOf(z.string()),
  projects: listOf(z.object({
    customer: z.string().nullable(),
    customer_type: z.string().nullable(),
    from_year: z.int().nullable(),
    to_year: z.int().nullable(),
    goes_on: z.boolean().nullable().describe('True only when they say that it still goes on'),
    nis: z.number().nullable(),
    description: z.string().nullable(),
  })),
  other: listOf(z.string()),
});
export type CompanyEdits = z.output<typeof CompanyEditsSchema>;

/** A model can answer with edits that hold nothing. */
export const hasEdits = ({ founded_year: founded, ...lists }: CompanyEdits) => founded !== null || Object.values(lists).some((list) => list.length > 0);

/** The facts as a model sees them, with the numbers that its edits name. */
export function numberedFacts({ foundedYear, turnover, staff, certificates, projects, other }: Company): object {
  const numbered = <T extends object>(list: readonly T[]) => list.map((fact, i) => ({ number: i + 1, ...fact }));
  const texts = (list: readonly string[]) => list.map((text, i) => ({ number: i + 1, text }));
  return { foundedYear, turnover, staff: numbered(staff), certificates: texts(certificates), projects: numbered(projects), other: texts(other) };
}

/** A fact that cannot be saved yet, because the person did not say a part that it needs. */
export interface MissingPart {
  part: 'turnover_year' | 'staff_count' | 'project_customer' | 'project_customer_type' | 'project_work' | 'project_years' | 'project_end';
  /** What the fact is about, in words or a number that came from the model. */
  about: string;
}

const MAX_TEXT = 300;
/** The facts are sent with every message, so they must not use up what a message may cost. */
const MAX_FACTS = 10_000;
/** A contract can end after today. */
const YEARS_AHEAD = 15;

/**
 * Makes the edits, and names what is still missing. A part of an existing fact that the edit leaves null
 * stays as it was. `company` is null when a fact is impossible, such as a turnover of a year to come.
 */
export function applyEdits(before: Company, edits: CompanyEdits, thisYear: number): { company: Company | null; missing: MissingPart[] } {
  const missing: MissingPart[] = [];
  // Cleaned like it will be shown, so that the person accepts exactly what is saved.
  const text = (value: string | null) => outsideText(value ?? '', MAX_TEXT) || null;

  function edited<Fact, Item>(facts: readonly Fact[], changes: readonly { number: number | null; item: Item | null }[], make: (item: Item, old: Fact | undefined) => Fact | null): Fact[] {
    const kept: (Fact | null)[] = [...facts];
    const added: Fact[] = [];
    for (const { number, item } of changes) {
      const at = number !== null && number >= 1 && number <= facts.length ? number - 1 : -1;
      if (item === null) {
        if (at >= 0) kept[at] = null;
        continue;
      }
      const made = make(item, facts[at]);
      if (made === null) continue;
      if (at >= 0) kept[at] = made;
      else added.push(made);
    }
    const seen = new Set<string>();
    return [...kept.filter((fact) => fact !== null), ...added].filter((fact) => {
      const key = JSON.stringify(fact);
      return !seen.has(key) && seen.add(key);
    });
  }

  const turnover = new Map(before.turnover.map((t) => [t.year, t.nis]));
  for (const { year, nis } of edits.turnover) {
    if (year === null) {
      if (nis !== null) missing.push({ part: 'turnover_year', about: nis.toLocaleString('en-US') });
    } else if (nis === null) turnover.delete(year);
    else turnover.set(year, nis);
  }
  const after = {
    id: before.id,
    foundedYear: edits.founded_year === 0 ? null : (edits.founded_year ?? before.foundedYear),
    turnover: [...turnover].map(([year, nis]) => ({ year, nis })).sort((a, b) => a.year - b.year),
    staff: edited(before.staff, edits.staff, (item, old) => {
      const role = text(item.role) ?? old?.role;
      const count = item.count ?? old?.count;
      if (role === undefined) return null;
      if (count === undefined) {
        missing.push({ part: 'staff_count', about: role });
        return null;
      }
      return { role, count, detail: text(item.detail) ?? old?.detail ?? null };
    }),
    certificates: edited(before.certificates, edits.certificates, text),
    projects: edited(before.projects, edits.projects, (item, old) => {
      const customer = text(item.customer) ?? old?.customer;
      const customerType = text(item.customer_type) ?? old?.customerType;
      const description = text(item.description) ?? old?.description;
      const fromYear = item.from_year ?? old?.fromYear;
      const toYear = item.goes_on ? null : (item.to_year ?? old?.toYear ?? null);
      const isEndKnown = toYear !== null || item.goes_on === true || old !== undefined;
      const about = customer ?? description ?? '';
      const lacks = (part: MissingPart['part']) => { missing.push({ part, about }); };
      if (customer === undefined) lacks('project_customer');
      else if (customerType === undefined) lacks('project_customer_type');
      if (description === undefined) lacks('project_work');
      if (fromYear === undefined) lacks('project_years');
      // A project that goes on is stronger than one that ended, so it is never assumed.
      else if (!isEndKnown) lacks('project_end');
      if (customer === undefined || customerType === undefined || description === undefined || fromYear === undefined || !isEndKnown) return null;
      return { customer, customerType, fromYear, toYear, nis: item.nis ?? old?.nis ?? null, description };
    }),
    other: edited(before.other, edits.other, text),
  };
  const isYear = (year: number, latest = thisYear) => year >= 1800 && year <= latest;
  const isPossible = (after.foundedYear === null || isYear(after.foundedYear))
    && after.turnover.every(({ year }) => isYear(year))
    && after.projects.every(({ fromYear, toYear, nis }) =>
      isYear(fromYear, thisYear + 1) && (toYear === null || (toYear >= fromYear && isYear(toYear, thisYear + YEARS_AHEAD))) && (nis === null || nis >= 0))
    && JSON.stringify(after).length <= MAX_FACTS;
  return { company: isPossible ? (CompanySchema.safeParse(after).data ?? null) : null, missing };
}
