import { use } from 'react';
import { TenderRow } from '../components/TenderRow.tsx';
import { useSource } from '../data/source.ts';
import type { Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf } from '../route.ts';
import { useStatusOf } from './use-status.ts';
import { useTriageOf } from './use-triage.ts';

export function TriageList() {
  const { t, pick, language } = useLanguage();
  const statusOf = useStatusOf();
  const source = useSource();
  const { tenders } = use(source.tenders());
  const triageOf = useTriageOf();
  const worthIt = tenders.filter(({ judgment }) => judgment.verdict === 'match' || judgment.verdict === 'unclear');
  const done = worthIt.filter(({ id }) => triageOf(id));
  // What can be triaged comes first. In the demo that is one tender.
  const notYet = worthIt.filter(({ id }) => !triageOf(id)).toSorted((a, b) => Number(source.canTriage(b.id)) - Number(source.canTriage(a.id)));
  const list = (name: string, some: Tender[]) => some.length > 0 && (
    <section>
      <h2>{name}</h2>
      <ul className="rows">
        {some.map((tender) => {
          const verdict = triageOf(tender.id)?.verdict;
          return <TenderRow key={tender.id} tender={tender} under="triage" text={verdict ? pick(verdict) : statusOf(tender.id) ?? (source.canTriage(tender.id) ? t('Ready to run', 'אפשר להריץ') : pick(tender.publisher))} />;
        })}
      </ul>
    </section>
  );
  return (
    <>
      <h1>{t('Triage', 'טריאז')}</h1>
      <p className="lead">
        {t('Choose a tender. The agent reads its documents, asks you what is missing, and judges each condition.', 'בוחרים מכרז. הסוכן קורא את המסמכים שלו, שואל אותך על מה שחסר ומעריך כל תנאי.')}
      </p>
      <section>
        <h2>{t('Your company', 'החברה שלך')}</h2>
        <ul className="rows">
          <li>
            <a className="row" href={hrefOf({ language, page: 'company', params: {} })}>
              <span>{t('Facts that the agent compares with each tender', 'העובדות שהסוכן משווה לכל מכרז')}</span>
              <span className="edit">{t('Edit', 'לערוך')}</span>
            </a>
          </li>
        </ul>
      </section>
      {list(t('Triaged', 'עברו טריאז'), done)}
      {list(t('Not triaged yet', 'עוד לא עברו טריאז'), notYet)}
    </>
  );
}
