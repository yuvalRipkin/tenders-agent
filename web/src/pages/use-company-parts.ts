import type { CompanyPart } from '../data/types.ts';
import { useLanguage } from '../language.ts';

export function useCompanyParts(): Record<CompanyPart, string> {
  const { t } = useLanguage();
  return {
    founded: t('Founded', 'שנת הקמה'),
    turnover: t('Yearly turnover, in shekels', 'מחזור שנתי, בשקלים'),
    staff: t('Staff', 'עובדים'),
    certificates: t('Certificates', 'תקנים ותעודות'),
    projects: t('Projects', 'פרויקטים'),
    approvals: t('Registration and approvals', 'רישום ואישורים'),
    other: t('Anything else', 'עוד עובדות'),
  };
}
