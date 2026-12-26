import { use } from 'react';
import { TenderRow } from '../components/TenderRow.tsx';
import { useReason } from '../components/use-reason.ts';
import { useSource } from '../data/source.ts';
import type { Answer } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf } from '../route.ts';
import { Conversation } from './Conversation.tsx';

export function Agent({ question, about }: { question: string | undefined; about: string | undefined }) {
  const { t } = useLanguage();
  const { chat } = useSource();
  return (
    <>
      <h1>{chat ? t('Talk with the agent', 'לדבר עם הסוכן') : t('Questions the agent can answer', 'שאלות שהסוכן יודע לענות עליהן')}</h1>
      {chat ? <Conversation provider={chat.provider} about={about} /> : <SavedAnswers question={question} />}
    </>
  );
}

/** For a host without a server: ready questions, and no field that looks like a conversation. */
function SavedAnswers({ question }: { question: string | undefined }) {
  const { t, pick, language } = useLanguage();
  const source = useSource();
  const questions = use(source.questions());
  const answer = question ? use(source.ask(question)) : null;
  return (
    <>
      <div aria-live="polite">{answer && <Answered answer={answer} />}</div>
      <section className="questions">
        <ul className="rows">
          {questions.filter((one) => one.en !== answer?.question.en).map((one) => (
            <li key={one.en}><a className="row" href={hrefOf({ language, page: 'agent', params: { q: pick(one) } })}>{pick(one)}</a></li>
          ))}
        </ul>
        <p className="note">
          {t(
            'Claude wrote these answers from the saved data. The real agent answers any question, with a model.',
            'את התשובות האלה Claude כתב מתוך הנתונים השמורים. הסוכן האמיתי עונה על כל שאלה, בעזרת מודל.',
          )}
        </p>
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
