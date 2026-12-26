import type { MouseEvent } from 'react';
import { useLanguage } from '../language.ts';
import { goBack, hrefOf, type Route } from '../route.ts';

/** Goes back to the page before, with its filter and its place. `to` is for a page that was opened directly. */
export function BackLink({ to, onBack = () => goBack(to) }: { to: Route; onBack?: () => void }) {
  const { t } = useLanguage();
  const onClick = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onBack();
  };
  return <a className="back" href={hrefOf(to)} onClick={onClick}>{t('Back', 'חזרה')}</a>;
}
