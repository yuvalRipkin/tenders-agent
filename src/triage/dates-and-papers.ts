import { formatIsraelTime, israelClock, israelDate } from '../israel-time.ts';
import type { DatesAndPapers } from '../tender/card.ts';
import type { TriageDocument } from './contract.ts';
import { recorded, renderPlaces, renderSource, renderToCheck, shown, tenderFiles, type TenderFiles, type TriageContext } from './tool.ts';

type TenderDate = DatesAndPapers['dates'][number];
type Paper = DatesAndPapers['papers'][number];

/** Every date of a tender and every paper to hand in, with quotes. PAID. */
export async function listDatesAndPapers(
  context: TriageContext, publicationNumber: string, maxCostUsd: number,
): Promise<{ list: DatesAndPapers; files: TenderFiles }> {
  const files = await tenderFiles(context, publicationNumber);
  const deadline = files.tender.deadline === null ? null : new Date(files.tender.deadline);
  const list = await recorded(
    context,
    { publicationNumber, kind: 'dates_and_papers', companyId: null, question: null, maxCostUsd },
    () => context.client.datesAndPapers({
      documents: files.documents, deadlineDate: deadline && israelDate(deadline), deadlineTime: deadline && israelClock(deadline), maxCostUsd,
    }),
  );
  return { list, files };
}

const KIND: Record<TenderDate['kind'], string> = {
  questions: 'שאלות הבהרה, מועד אחרון',
  answers: 'תשובות לשאלות',
  conference: 'כנס או סיור מציעים',
  opening: 'פתיחת ההגשה',
  submission: 'הגשת הצעות, מועד אחרון',
  offer_validity: 'תוקף ההצעה',
  guarantee_validity: 'תוקף ערבות ההצעה',
  other: 'מועד נוסף',
};
/** What a tender nearly always has. When one was not found, the person has to know that. */
const EXPECTED = ['questions', 'submission', 'offer_validity'] as const;
const STAGES: [Paper['stage'], string][] = [
  ['offer', 'לצרף להצעה'], ['on_request', 'רק אם עורך המכרז יבקש'], ['winner', 'רק מהזוכה'],
];

/** Written by code, in Hebrew like the card. `today` is a calendar date in Israel. */
export function renderDatesAndPapers(list: DatesAndPapers, files: TenderFiles, today: string): string {
  const { tender, documents } = files;
  const current = list.dates.filter((d) => d.status !== 'replaced');
  const replaced = list.dates.filter((d) => d.status === 'replaced');
  const missing = EXPECTED.filter((kind) => !current.some((d) => d.kind === kind));
  const dates = [
    ...current.map((d) => renderDate(d, documents, today)),
    ...(missing.length === 0 ? [] : [`- לא נמצא במסמכים שנקראו: ${missing.map((kind) => KIND[kind]).join('; ')}`]),
  ];
  const papers = list.papers.filter((p) => !p.isCancelled);
  const cancelled = list.papers.filter((p) => p.isCancelled);
  const section = (title: string, lines: string[]) => (lines.length === 0 ? [] : [title, lines.join('\n')]);
  const check = renderToCheck(list, files, {
    quote_not_found: 'ייתכן שיש מועד או נייר שלא זוהה בוודאות',
    words_only: 'מוזכר מועד או נייר לצירוף שלא נמצא ברשימה',
  });
  return [
    `# מועדים וניירות: ${shown(tender.title)}`,
    `**המועד האחרון להגשה בעמוד הרשמי: ${tender.deadline === null ? 'לא ידוע' : formatIsraelTime(tender.deadline, 'he')}**`,
    'רשימה ניסיונית: ייתכן שחסר בה מסמך. לפני הגשה יש לעבור גם על רשימת הנספחים שבחוברת.',
    ...section('## מועדים', dates),
    ...section('### מועדים קודמים שהוחלפו', replaced.map((d) => renderDate(d, documents, today))),
    `## ניירות (${papers.length})`,
    ...(papers.length === 0 ? ['לא נמצאו ניירות במסמכים שנקראו. זה לא אומר שאין.'] : []),
    ...STAGES.flatMap(([stage, title]) => {
      const chosen = papers.filter((p) => p.stage === stage);
      return section(`### ${title} (${chosen.length})`, chosen.map((p) => renderPaper(p, documents)));
    }),
    ...section('### בוטלו במסמך מאוחר יותר', cancelled.map((p) => renderPaper(p, documents))),
    ...section('## שינויים שלא שויכו למועד או לנייר', list.unmatchedChanges.map((c) => `- ${shown(c.text)} ${renderSource(c.source, documents)}`)),
    ...section('## לבדוק במסמכים', check.map((line) => `- ${line}`)),
    `הציטוטים הם מהמסמכים. לפני הגשה יש לבדוק את המועדים והניירות [בעמוד הרשמי](${tender.url}).`,
  ].join('\n\n');
}

function renderDate(d: TenderDate, documents: readonly TriageDocument[], today: string): string {
  const day = d.date === null ? 'בלי תאריך' : d.date.split('-').reverse().join('.');
  const isPast = d.date !== null && d.date < today && d.status !== 'replaced';
  const when = `${day}${d.time === null ? '' : ` ${d.time}`}${isPast ? ' (עבר)' : ''}`;
  return [
    `- **${when}** ${KIND[d.kind]}: ${shown(d.text)}`,
    `  - ציטוט: ${renderSource(d.source, documents)}`,
    ...(d.isCounted ? ['  - התאריך חושב מהמועד האחרון שבעמוד הרשמי'] : []),
    ...(d.status === 'unclear' ? ['  - המקורות לא מסכימים על המועד הזה. לבדוק בעמוד הרשמי'] : []),
    ...renderAlsoAt(d.alsoAt, documents),
  ].join('\n');
}

function renderPaper(p: Paper, documents: readonly TriageDocument[]): string {
  return [
    `- ${shown(p.name)}`,
    `  - ציטוט: ${renderSource(p.source, documents)}`,
    ...(p.replaced ? [`  - במקום: ${renderSource(p.replaced, documents)}`] : []),
    ...renderAlsoAt(p.alsoAt, documents),
  ].join('\n');
}

const renderAlsoAt = (places: TenderDate['alsoAt'], documents: readonly TriageDocument[]) =>
  places.length === 0 ? [] : [`  - גם ב${renderPlaces(places, documents)}`];
