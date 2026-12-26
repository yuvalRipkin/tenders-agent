import { BackLink } from '../components/BackLink.tsx';
import { ReplyChoice } from '../components/ReplyChoice.tsx';
import type { Question, Replies } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { goBack, replaceRoute, type Route } from '../route.ts';
import { useCompany, useSession } from '../session.ts';
import { useState } from 'react';

/** What the agent has to know before it judges a tender, one question at a time. */
export function Questions({ route, id, questions, given }: { route: Route; id: string; questions: Question[]; given: Replies }) {
  const { t, pick } = useLanguage();
  const { judge } = useSession();
  const company = useCompany();
  const [replies, setReplies] = useState(given);
  const index = Math.min(Math.max(Math.trunc(Number(route.params.question)) || 1, 1), questions.length) - 1;
  const question = questions[index]!;
  const tender: Route = { ...route, params: {} };
  // All questions are one step for the back button, which leads to the tender.
  const show = (next: number) => replaceRoute({ ...route, params: { question: String(next + 1) } });
  const finish = (all: Replies) => {
    judge(id, all, company);
    goBack(tender);
  };
  return (
    <>
      <BackLink to={tender} onBack={() => (index > 0 ? show(index - 1) : goBack(tender))} />
      <div aria-live="polite">
        <p className="muted">{t(`Question ${index + 1} of ${questions.length}`, `שאלה ${index + 1} מתוך ${questions.length}`)}</p>
        <h1 className="question">{pick(question.text)}</h1>
      </div>
      <ReplyChoice
        label={pick(question.text)}
        chosen={replies[question.id]}
        onChoose={(reply) => {
          const all = { ...replies, [question.id]: reply };
          setReplies(all);
          if (index + 1 < questions.length) show(index + 1);
          else finish(all);
        }}
      />
      <section className="says">
        <h2>{t('What the tender says', 'מה כתוב במכרז')}</h2>
        {question.quotes.map((quote) => <blockquote key={quote} dir="rtl" lang="he">{quote}</blockquote>)}
        <p className="note">{pick(question.source)}</p>
      </section>
      <button type="button" className="link" onClick={() => finish(replies)}>{t('Skip the rest and judge now', 'לדלג על השאר ולהעריך עכשיו')}</button>
    </>
  );
}
