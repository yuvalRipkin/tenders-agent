import type { Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';

/** Why the agent decided what it did about a tender. */
export function useReason(): (tender: Tender) => string {
  const { t, pick } = useLanguage();
  return ({ judgment }) => {
    if (judgment.verdict === 'excluded') return t(`Your profile leaves out titles with “${judgment.word}”.`, `הפרופיל שלך משמיט כותרות עם ”${judgment.word}“.`);
    if (judgment.verdict === 'not-judged') return t('Not judged yet, because its page did not open.', 'עוד לא נשפט, כי העמוד שלו לא נפתח.');
    return pick(judgment.reason);
  };
}
