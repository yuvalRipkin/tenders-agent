import { readFileSync } from 'node:fs';
import { z } from 'zod';

const text = z.string().min(1);

/** What is known about the company that would bid. A fact that is missing is unknown, and never a no. */
export const CompanySchema = z.strictObject({
  /** Names the company. Cards are saved per id. */
  id: text,
  foundedYear: z.int().nullable(),
  turnover: z.array(z.strictObject({ year: z.int(), nis: z.number().min(0) })),
  /** `detail` is for what a condition may ask, such as years of experience and degrees. */
  staff: z.array(z.strictObject({ role: text, count: z.int().min(0), detail: z.string().nullable() })),
  certificates: z.array(text),
  projects: z.array(z.strictObject({
    customer: text,
    /** Such as government ministry, local authority or private company. */
    customerType: text,
    fromYear: z.int(),
    /** Null while it goes on. */
    toYear: z.int().nullable(),
    nis: z.number().nullable(),
    description: text,
  })),
  /** Anything else, one fact each, such as a security clearance. */
  other: z.array(text),
});
export type Company = z.output<typeof CompanySchema>;

/** A company of which nothing is known yet. Its facts come from the conversation. */
export const emptyCompany = (id: string): Company =>
  ({ id, foundedYear: null, turnover: [], staff: [], certificates: [], projects: [], other: [] });

/** True when nothing is known, also after the person took back every fact. */
export const isEmptyCompany = (company: Company) => JSON.stringify(company) === JSON.stringify(emptyCompany(company.id));

/** Reads the facts from a JSON file. Real ones stay out of the repository, which is public. */
export function loadCompany(file: string): Company {
  try {
    return CompanySchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    const reason = error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;
    throw new Error(`Cannot use company ${file}: ${reason}`, { cause: error });
  }
}
