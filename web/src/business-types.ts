import type { Text } from './data/types.ts';

/** The types that the agent sorts tenders into. `src/tender/business-type.ts` has the same list, and `tests/web.test.ts` compares them. */
export const BUSINESS_TYPES = {
  software: { en: 'Software, data and cyber', he: 'תוכנה, מידע וסייבר' },
  it: { en: 'Computers and communications', he: 'מחשוב ותקשורת' },
  medical: { en: 'Medical supplies', he: 'ציוד רפואי' },
  care: { en: 'Health and welfare services', he: 'שירותי בריאות ורווחה' },
  consulting: { en: 'Consulting, research and legal', he: 'ייעוץ, מחקר ומשפט' },
  engineering: { en: 'Engineering, planning and environment', he: 'הנדסה, תכנון וסביבה' },
  construction: { en: 'Building and maintenance', he: 'בנייה ותחזוקה' },
  security: { en: 'Security and safety', he: 'ביטחון ובטיחות' },
  training: { en: 'Training, education and events', he: 'הדרכה, חינוך ואירועים' },
  food: { en: 'Food and catering', he: 'מזון והסעדה' },
  transport: { en: 'Transport and storage', he: 'תחבורה, הובלה ואחסון' },
  goods: { en: 'Goods, furniture and textiles', he: 'ציוד, ריהוט וטקסטיל' },
  energy: { en: 'Energy, water, gas and waste', he: 'אנרגיה, מים, גז ופסולת' },
  office: { en: 'Office, finance and media services', he: 'שירותי משרד, כספים ומדיה' },
  property: { en: 'Property', he: 'נדל"ן' },
} satisfies Record<string, Text>;

export type BusinessType = keyof typeof BUSINESS_TYPES;

export const isBusinessType = (value: string): value is BusinessType => Object.hasOwn(BUSINESS_TYPES, value);
