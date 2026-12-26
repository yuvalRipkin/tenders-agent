import { use } from 'react';
import { ReplyChoice } from '../components/ReplyChoice.tsx';
import { useSource } from '../data/source.ts';
import type { Replies } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf } from '../route.ts';
import { useCompany, useSession } from '../session.ts';
import { useStatusOf } from './use-status.ts';

/** A triage that the agent started: its questions, one at a time, and then what it found. The same one as on the page of the tender. */
export function TriageInTalk({ id }: { id: string }) {
  const { t, pick, language } = useLanguage();
  const { started, keepReplies, judge } = useSession();
  const company = useCompany();
  const status = useStatusOf()(id);
  const { tenders } = use(useSource().tenders());
  const now = started[id];
  if (!now) return null;
  if (now.step === 'done') {
    const tender = tenders.find((one) => one.id === id);
    return (
      <div role="status">
        <p><b>{pick(now.triage.verdict)}</b></p>
        <p><a className="link" href={hrefOf({ language, page: 'triage', tenderId: id, params: {} })}>{t('Open the whole triage', 'לפתוח את הטריאז המלא')}</a>{tender && <span className="hidden">: {pick(tender.title)}</span>}</p>
      </div>
    );
  }
  if (now.step !== 'asking') return <p className="muted" role="status">{status}</p>;
  const { questions, replies } = now;
  const index = questions.findIndex((one) => !replies[one.id]);
  const question = questions[index] ?? questions.at(-1)!;
  const answer = (all: Replies) => {
    if (questions.every((one) => all[one.id])) judge(id, all, company);
    else keepReplies(id, all);
  };
  return (
    <div className="ask">
      <div aria-live="polite">
        <p className="muted">{t(`Question ${index + 1} of ${questions.length}`, `שאלה ${index + 1} מתוך ${questions.length}`)}</p>
        <p><b>{pick(question.text)}</b></p>
      </div>
      <ReplyChoice key={question.id} label={pick(question.text)} chosen={undefined} onChoose={(reply) => answer({ ...replies, [question.id]: reply })} />
      <details key={`${question.id} quote`}>
        <summary>{t('What the tender says', 'מה כתוב במכרז')}</summary>
        {question.quotes.map((quote) => <blockquote key={quote} dir="rtl" lang="he">{quote}</blockquote>)}
        <p className="note">{pick(question.source)}</p>
      </details>
      <button type="button" className="link" onClick={() => judge(id, replies, company)}>{t('Skip the rest and judge now', 'לדלג על השאר ולהעריך עכשיו')}</button>
    </div>
  );
}
