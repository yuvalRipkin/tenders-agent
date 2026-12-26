import { useLanguage } from '../language.ts';
import { useSession } from '../session.ts';

/** What a triage that was started here is doing now, in words. */
export function useStatusOf(): (tenderId: string) => string | undefined {
  const { t } = useLanguage();
  const { started } = useSession();
  return (id) => {
    const now = started[id];
    if (now?.step === 'reading') return t('Reading the documents', 'קורא את המסמכים');
    if (now?.step === 'asking') return t(`${now.questions.length} questions wait for your answer`, `${now.questions.length} שאלות מחכות לתשובה שלך`);
    if (now?.step === 'comparing') return t('Comparing the conditions with your facts and answers', 'משווה את התנאים לעובדות ולתשובות שלך');
    return undefined;
  };
}
