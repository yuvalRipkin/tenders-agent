import type { Tender, TenderDetails } from '../../src/tender/tender.ts';

export const NOW = new Date('2026-12-26T05:00:00Z');

export function tender(publicationNumber: string, overrides: Partial<Tender> = {}): Tender {
  return {
    publicationNumber,
    title: `פיתוח מערכת ${publicationNumber}`,
    type: 'מכרז פומבי',
    publisher: 'משרד לדוגמה',
    status: 'open',
    statusText: 'פורסם',
    procedureNumber: null,
    publishedOn: '2026-12-20',
    updatedOn: '2026-12-24',
    deadline: '2027-01-31T10:00:00.000Z',
    url: `https://mr.gov.il/ilgstorefront/he/p/${publicationNumber}`,
    ...overrides,
  };
}

export function details(publicationNumber: string, overrides: Partial<Tender> = {}): TenderDetails {
  return {
    ...tender(publicationNumber, overrides),
    submissionOpensAt: null,
    topics: [],
    documents: [],
    problems: [],
  };
}
