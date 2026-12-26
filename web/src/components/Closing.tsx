import type { Tender } from '../data/types.ts';
import { daysUntil, israelNow, useLanguage } from '../language.ts';

const SOON_DAYS = 3;

/** When a tender closes, by the clock of today and not by the day the data was saved. */
export function Closing({ tender, quiet = false, withTime = false }: { tender: Tender; quiet?: boolean; withTime?: boolean }) {
  const { t, date } = useLanguage();
  const now = israelNow();
  const days = daysUntil(tender.closesAt, now);
  const closed = tender.closesAt <= now;
  const day = date(withTime ? tender.closesAt : tender.closesAt.slice(0, 10));

  if (closed) return <span className="closing">{t(`Closed ${day}`, `המועד עבר: ${day}`)}</span>;
  if (days > SOON_DAYS || quiet || withTime) {
    const soon = days <= SOON_DAYS && !quiet;
    return <span className={soon ? 'closing soon' : 'closing'}>{t(`Closes ${day}`, `נסגר ב-${day}`)}</span>;
  }
  const text =
    days === 0 ? t('Closes today', 'נסגר היום')
    : days === 1 ? t('Closes tomorrow', 'נסגר מחר')
    : t(`Closes in ${days} days`, days === 2 ? 'נסגר בעוד יומיים' : `נסגר בעוד ${days} ימים`);
  return <span className="closing soon">{text}</span>;
}
