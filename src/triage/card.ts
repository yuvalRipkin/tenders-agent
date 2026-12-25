import { israelDate } from '../israel-time.ts';
import type { Card, Condition } from '../tender/card.ts';
import type { Company } from './company.ts';
import type { TriageDocument } from './contract.ts';
import { recorded, renderLeftOut, renderPlace, renderSource, shown, tenderFiles, type TenderFiles, type TriageContext } from './tool.ts';

/** The tender card: every condition with its quote and page, and how the company stands. PAID. */
export async function makeCard(
  context: TriageContext, publicationNumber: string, company: Company, maxCostUsd: number,
): Promise<{ card: Card; files: TenderFiles }> {
  const files = await tenderFiles(context, publicationNumber);
  const card = await recorded(
    context,
    { publicationNumber, kind: 'card', companyId: company.id, question: null, maxCostUsd },
    async () => {
      const made = await context.client.card({
        documents: files.documents, company, today: israelDate(context.now()), deadline: files.tender.deadline, maxCostUsd,
      });
      // The service does not know about documents that are not here.
      return files.missing.length > 0 && made.recommendation === 'go' ? { ...made, recommendation: 'check_first' as const } : made;
    },
  );
  return { card, files };
}

const RECOMMENDATION = {
  go: 'אפשר להתקדם: כל תנאי הסף שנמצאו מתקיימים',
  check_first: 'לבדוק לפני שמחליטים: יש תנאים או עמודים שלא הוכרעו',
  no: 'לא מתאים כרגע: יש תנאי סף שלא מתקיים',
};
const STATUS: [Condition['status'], string][] = [
  ['unmet', 'לא מתקיימים'], ['unknown', 'לא ידוע'], ['met', 'מתקיימים'], ['cancelled', 'בוטלו'],
];
const WHY = {
  no_text: 'בלי טקסט, כנראה סריקה',
  garbled: 'הטקסט משובש',
  not_read: 'לא נקרא',
  quote_not_found: 'ייתכן שיש תנאי שלא זוהה בוודאות',
  words_only: 'מוזכרות מילים של תנאי סף ולא נמצא תנאי',
};

/** Written by code from the card, in Hebrew like the daily report. The only link is the official page. */
export function renderCard(card: Card, { tender, documents, missing }: TenderFiles): string {
  const conditions = STATUS.flatMap(([status, title]) => {
    const chosen = card.conditions.filter((c) => c.status === status);
    return chosen.length === 0 ? [] : [`### ${title} (${chosen.length})`, chosen.map((c) => renderCondition(c, documents)).join('\n')];
  });
  const points = (title: string, list: Card['risks']) =>
    list.length === 0 ? [] : [`## ${title}`, list.map((p) => `- ${shown(p.text)} ${renderSource(p.source, documents)}`).join('\n')];
  const check = [
    ...card.pagesToCheck.map((p) => `${renderPlace(p, documents)}: ${WHY[p.why]}`),
    ...renderLeftOut(card.unreadDocuments, { documents, missing }),
  ];
  return [
    `# ${shown(tender.title)}`,
    `**${RECOMMENDATION[card.recommendation]}**`,
    `## תנאי סף (${card.conditions.length})`,
    ...(conditions.length === 0 ? ['לא נמצאו תנאי סף במסמכים שנקראו. זה לא אומר שאין.'] : conditions),
    ...points('שינויים שלא שויכו לתנאי', card.unmatchedChanges),
    ...points('איך נבחרת ההצעה', card.criteria),
    ...points('סיכונים', card.risks),
    ...(check.length === 0 ? [] : ['## לבדוק במסמכים', check.map((line) => `- ${line}`).join('\n')]),
    `הציטוטים הם מהמסמכים. הסיכומים וההשוואה לחברה הם הערכה. לפני הגשה יש לבדוק את התנאים [בעמוד הרשמי](${tender.url}).`,
  ].join('\n\n');
}

function renderCondition(condition: Condition, documents: readonly TriageDocument[]): string {
  const { requirement, source, reason, missingFact, replaced } = condition;
  return [
    `- ${shown(requirement)}`,
    `  - ציטוט: ${renderSource(source, documents)}`,
    `  - ${shown(reason)}`,
    ...(missingFact ? [`  - חסר: ${shown(missingFact)}`] : []),
    ...(replaced ? [`  - במקום: ${renderSource(replaced, documents)}`] : []),
  ].join('\n');
}
