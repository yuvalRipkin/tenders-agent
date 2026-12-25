import type { TenderAnswer } from '../tender/card.ts';
import { recorded, renderLeftOut, renderSource, shown, tenderFiles, type TenderFiles, type TriageContext } from './tool.ts';

/** Answers a question from the documents of one tender, with quotes. PAID. */
export async function askTender(
  context: TriageContext, publicationNumber: string, question: string, maxCostUsd: number,
): Promise<{ answer: TenderAnswer; files: TenderFiles }> {
  const files = await tenderFiles(context, publicationNumber);
  const answer = await recorded(
    context,
    { publicationNumber, kind: 'question', companyId: null, question, maxCostUsd },
    () => context.client.question({ documents: files.documents, question, maxCostUsd }),
  );
  return { answer, files };
}

export function renderAnswer({ answer, sources, unreadDocuments }: TenderAnswer, files: TenderFiles): string {
  return [
    answer === null ? 'לא נמצאה תשובה במסמכים שנקראו.' : shown(answer),
    ...(sources.length === 0 ? [] : [sources.map((s) => `- ${renderSource(s, files.documents)}`).join('\n')]),
    ...renderLeftOut(unreadDocuments, files),
    `[לעמוד הרשמי](${files.tender.url})`,
  ].join('\n\n');
}
