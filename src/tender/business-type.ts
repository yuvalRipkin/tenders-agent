import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Tender } from './tender.ts';

/**
 * The types of business that tenders are sorted into, for a person who browses. Whether a tender fits
 * one business is another question, and only the agent's judgment against a profile answers it.
 *
 * To change the list, edit it here. Every tender is then sorted again by itself, for about a cent.
 */
export const BUSINESS_TYPES = {
  software: { he: 'תוכנה, מידע וסייבר', en: 'Software, data and cyber', covers: 'developing or implementing information systems, software licences, AI, data analysis, cyber security' },
  it: { he: 'מחשוב ותקשורת', en: 'Computers and communications', covers: 'computers, screens, printers, servers, telephony, internet access, and running or maintaining them, scanning and digitising' },
  medical: { he: 'ציוד רפואי', en: 'Medical supplies', covers: 'medical devices, disposables, implants, drugs, laboratory equipment of hospitals, hygiene products for patients' },
  care: { he: 'שירותי בריאות ורווחה', en: 'Health and welfare services', covers: 'doctors, therapists, medical opinions, treatment, welfare programmes, youth at risk, care of people' },
  consulting: { he: 'ייעוץ, מחקר ומשפט', en: 'Consulting, research and legal', covers: 'advisers, policy and economic studies, organisational consulting, research, surveys, legal and patent services' },
  engineering: { he: 'הנדסה, תכנון וסביבה', en: 'Engineering, planning and environment', covers: 'engineers, architects, town and master planning, project management of construction, technical inspection, environmental advice' },
  construction: { he: 'בנייה ותחזוקה', en: 'Building and maintenance', covers: 'building works, renovation, electrical works, plumbing, air conditioning, upkeep and cleaning of buildings' },
  security: { he: 'ביטחון ובטיחות', en: 'Security and safety', covers: 'guards, cameras, alarms, weapons and their systems, screening devices, police and rescue equipment' },
  training: { he: 'הדרכה, חינוך ואירועים', en: 'Training, education and events', covers: 'courses, teaching, lectures, educational programmes, running or supervising courses, conferences, event production, halls' },
  food: { he: 'מזון והסעדה', en: 'Food and catering', covers: 'food products, catering, storing emergency food stocks, food inspection' },
  transport: { he: 'תחבורה, הובלה ואחסון', en: 'Transport and storage', covers: 'buying vehicles and forklifts, passenger rides, public transport lines, towing, deliveries, mail, moving and storing goods' },
  goods: { he: 'ציוד, ריהוט וטקסטיל', en: 'Goods, furniture and textiles', covers: 'furniture, clothing, textiles, household and sports goods, appliances, materials, measuring instruments and other equipment' },
  energy: { he: 'אנרגיה, מים, גז ופסולת', en: 'Energy, water, gas and waste', covers: 'electricity production, gas and fuel supply, desalination, sewage, waste removal, recycling' },
  office: { he: 'שירותי משרד, כספים ומדיה', en: 'Office, finance and media services', covers: 'manpower and recruitment, accounting and audit, banking, insurance, translation, typing, advertising and media buying' },
  property: { he: 'נדל"ן', en: 'Property', covers: 'buying, selling or renting an apartment, building or land' },
} as const satisfies Record<string, { he: string; en: string; covers: string }>;
export type BusinessType = keyof typeof BUSINESS_TYPES;

export const BUSINESS_TYPE_IDS = Object.keys(BUSINESS_TYPES) as [BusinessType, ...BusinessType[]];
export const BusinessTypeSchema = z.enum(BUSINESS_TYPE_IDS);

/** More would say that the tender is for everyone. */
export const MAX_TYPES = 3;

/** One tender lists 119 topics. The first ones are enough, and the title weighs more. */
const MAX_TOPICS = 20;

/** What a model sees of a tender to sort it. `topics` is null when its page was not read yet. */
export const shownToSort = ({ publicationNumber, title, publisher }: Pick<Tender, 'publicationNumber' | 'title' | 'publisher'>, topics: readonly string[] | null) => ({
  publicationNumber,
  title,
  publisher,
  topics: topics?.slice(0, MAX_TOPICS) ?? null,
});
export type ShownToSort = ReturnType<typeof shownToSort>;

/** Saved with the types, so that a tender is sorted again when it reads differently or the list of types changed. */
export function sortingFingerprint(shown: ShownToSort): string {
  return createHash('sha256').update(JSON.stringify([shown, BUSINESS_TYPES])).digest('hex').slice(0, 16);
}
