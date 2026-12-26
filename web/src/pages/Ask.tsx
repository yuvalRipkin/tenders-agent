import { use } from 'react';
import { TenderRow } from '../components/TenderRow.tsx';
import { useReason } from '../components/use-reason.ts';
import { useSource } from '../data/source.ts';
import type { Answer } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf, openRoute } from '../route.ts';

export function Ask({ question }: { question: string | undefined }) {
  const { t, pick, language } = useLanguage();
  const source = useSource();
  const questions = use(source.questions());
  const answer = question ? use(source.ask(question)) : null;
  const label = t('Ask about the tenders', 'שאלה על המכרזים');
  return (
    <>
      <h1>{t('Ask the agent', 'לשאול את הסוכן')}</h1>
      <form
        className="ask"
        onSubmit={(event) => {
          event.preventDefault();
          const asked = new FormData(event.currentTarget).get('question');
          if (typeof asked !== 'string' || !asked.trim()) return;
          event.currentTarget.reset();
          openRoute({ language, page: 'ask', params: { q: asked.trim() } });
        }}
      >
        <input name="question" aria-label={label} placeholder={label} autoComplete="off" maxLength={300} />
        <button type="submit" className="button">{t('Ask', 'לשאול')}</button>
      </form>
      <div aria-live="polite">
        {answer ? <Answered answer={answer} /> : question && (
          <section className="answer">
            <h2 dir="auto">{question}</h2>
            <p>{t('The demo has saved answers to the questions below only.', 'בהדגמה יש תשובות שמורות רק לשאלות שלמטה.')}</p>
          </section>
        )}
      </div>
      <section className="questions">
        <h2>{t('Questions to try', 'שאלות לדוגמה')}</h2>
        <ul className="rows">
          {questions.filter((one) => one.en !== answer?.question.en).map((one) => (
            <li key={one.en}><a className="row" href={hrefOf({ language, page: 'ask', params: { q: pick(one) } })}>{pick(one)}</a></li>
          ))}
        </ul>
        <p className="note">{t('Claude wrote these answers from the saved data. The real agent answers with a model.', 'את התשובות האלה Claude כתב מתוך הנתונים השמורים. הסוכן האמיתי עונה בעזרת מודל.')}</p>
      </section>
    </>
  );
}

function Answered({ answer }: { answer: Answer }) {
  const { t, pick } = useLanguage();
  const { tenders } = use(useSource().tenders());
  const reasonOf = useReason();
  const about = answer.tenderIds.flatMap((id) => tenders.find((one) => one.id === id) ?? []);
  const only = about.length === 1 ? about[0] : undefined;
  return (
    <section className="answer">
      <h2>{pick(answer.question)}</h2>
      <p>{pick(answer.answer)}</p>
      {answer.quote && <blockquote dir="rtl" lang="he">{answer.quote}</blockquote>}
      <p className="note">
        {pick(answer.source)}
        {only && <> <a className="official" href={only.url} target="_blank" rel="noopener noreferrer">{t('Official page', 'העמוד הרשמי')}</a></>}
      </p>
      <ul className="rows">
        {about.map((tender) => <TenderRow key={tender.id} tender={tender} text={only ? pick(tender.publisher) : reasonOf(tender)} score />)}
      </ul>
    </section>
  );
}
