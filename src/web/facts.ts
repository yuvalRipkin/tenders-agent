import { CompanySchema, type Company } from '../company.ts';

/** The facts of a company, as they travel. Which profile they belong to is decided on the server. */
export const FactsSchema = CompanySchema.omit({ id: true });
export type Facts = Omit<Company, 'id'>;
export const factsOf = (company: Company): Facts => FactsSchema.strip().parse(company);
