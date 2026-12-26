import { use } from 'react';
import { TenderRow } from '../components/TenderRow.tsx';
import { useSource } from '../data/source.ts';
import type { Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { useTriageOf } from './use-triage.ts';

export function TriageList() {
  const { t, pick } = useLanguage();
  const { tenders } = use(useSource().tenders());
  const triageOf = useTriageOf();
  const worthIt = tenders.filter(({ judgment }) => judgment.verdict === 'match' || judgment.verdict === 'unclear');
  const done = worthIt.filter(({ id }) => triageOf(id));
  const notYet = worthIt.filter(({ id }) => !triageOf(id));
  const list = (name: string, some: Tender[]) => some.length > 0 && (
    <section>
      <h2>{name}</h2>
      <ul className="rows">
        {some.map((tender) => {
          const verdict = triageOf(tender.id)?.verdict;
          return <TenderRow key={tender.id} tender={tender} under="triage" text={pick(verdict ?? tender.publisher)} />;
        })}
      </ul>
    </section>
  );
  return (
    <>
      <h1>{t('Triage', 'טריאז')}</h1>
      <p className="lead">
        {t('Choose a tender. The agent reads its documents and lists the conditions, dates and papers.', 'בוחרים מכרז. הסוכן קורא את המסמכים שלו ומפרט את התנאים, המועדים והניירות.')}
      </p>
      {list(t('Triaged', 'עברו טריאז'), done)}
      {list(t('Not triaged yet', 'עוד לא עברו טריאז'), notYet)}
    </>
  );
}
