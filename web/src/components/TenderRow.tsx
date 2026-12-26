import type { Judgment, Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf } from '../route.ts';
import { Closing } from './Closing.tsx';

/** One tender in a list. The whole row is a link. */
export function TenderRow({ tender, text, score = false, under = 'tenders' }: { tender: Tender; text: string; score?: boolean; under?: 'tenders' | 'triage' }) {
  const { language, pick } = useLanguage();
  const { verdict } = tender.judgment;
  return (
    <li>
      <a className={score ? 'row scored' : 'row'} href={hrefOf({ language, page: under, tenderId: tender.id, params: {} })}>
        {score && <Score judgment={tender.judgment} />}
        <span className="row-text">
          <span className="row-title">{pick(tender.title)}</span>
          <span className="muted">{text}</span>
        </span>
        <Closing tender={tender} quiet={score && (verdict === 'reject' || verdict === 'excluded')} />
      </a>
    </li>
  );
}

function Score({ judgment }: { judgment: Judgment }) {
  const { t } = useLanguage();
  const score = 'score' in judgment ? judgment.score : null;
  return (
    <span className={`score ${judgment.verdict}`}>
      {score === null ? <span aria-hidden="true">–</span> : <><span className="hidden">{t('Score ', 'ציון ')}</span>{score}</>}
    </span>
  );
}
