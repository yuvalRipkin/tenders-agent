import { use } from 'react';
import { BackLink } from '../components/BackLink.tsx';
import { Closing } from '../components/Closing.tsx';
import { useReason } from '../components/use-reason.ts';
import { useSource } from '../data/source.ts';
import type { Judgment, Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf, openRoute, type Language, type Page, type Route } from '../route.ts';
import { useSession } from '../session.ts';
import { TriageCard } from './TriageCard.tsx';
import { useStatusOf } from './use-status.ts';
import { useTriageOf } from './use-triage.ts';

export function TenderPage({ id, under }: { id: string; under: Page }) {
  const { t, language, pick } = useLanguage();
  const tender = use(useSource().tenders()).tenders.find((one) => one.id === id);
  const triage = useTriageOf()(id);
  const { started } = useSession();
  const { chat } = useSource();
  const back = <BackLink to={{ language, page: under, params: {} }} />;
  if (!tender) return <>{back}<h1>{t('This tender is not in the saved data', 'המכרז הזה לא נמצא בנתונים השמורים')}</h1></>;
  return (
    <>
      {back}
      <h1>{pick(tender.title)}</h1>
      <p className="lead">{pick(tender.publisher)}</p>
      <p className="when"><Closing tender={tender} withTime /></p>
      <p className="actions">
        <a className="official" href={tender.url} target="_blank" rel="noopener noreferrer">{t('Official page', 'העמוד הרשמי')}</a>
        {chat && <a className="link" href={hrefOf({ language, page: 'agent', params: { about: id } })}>{t('Ask the agent', 'לשאול את הסוכן')}</a>}
      </p>
      <Decision tender={tender} />
      <section className="triage">
        <h2>{t('Triage', 'טריאז')}</h2>
        {triage ? <TriageCard triage={triage}>{started[id] && <ChangeAnswers under={under} id={id} />}</TriageCard> : <StartTriage id={id} under={under} />}
      </section>
    </>
  );
}

function Decision({ tender }: { tender: Tender }) {
  const { t } = useLanguage();
  const reasonOf = useReason();
  const { judgment } = tender;
  const heads: Record<Judgment['verdict'], string> = {
    match: t('Why it fits', 'למה זה מתאים'),
    unclear: t('What is unclear', 'מה לא ברור'),
    reject: t('Why it was rejected', 'למה זה נדחה'),
    excluded: t('Why it was removed', 'למה זה הוסר'),
    'not-judged': t('Not judged', 'לא נשפט'),
  };
  return (
    <section className="decision">
      <h2>{heads[judgment.verdict]}</h2>
      <p>{reasonOf(tender)}</p>
      {'score' in judgment && (
        <p className="note">
          {t(
            `Score ${judgment.score} of 100. The agent’s estimate from the official page, without the tender documents.`,
            `ציון ${judgment.score} מתוך 100. הערכה של הסוכן לפי העמוד הרשמי, בלי מסמכי המכרז.`,
          )}
        </p>
      )}
    </section>
  );
}

const questionsOf = (language: Language, page: Page, tenderId: string): Route => ({ language, page, tenderId, params: { question: '1' } });

function ChangeAnswers({ id, under }: { id: string; under: Page }) {
  const { t, language } = useLanguage();
  return (
    <p className="changes">
      <a className="link" href={hrefOf(questionsOf(language, under, id))}>{t('Change your answers', 'לשנות את התשובות')}</a>
      <span className="note">{t('The questions are part of the demo. The real agent does not ask them yet.', 'השאלות הן חלק מההדגמה. הסוכן האמיתי עוד לא שואל אותן.')}</span>
    </p>
  );
}

function StartTriage({ id, under }: { id: string; under: Page }) {
  const { t, language } = useLanguage();
  const source = useSource();
  const { started, startTriage, checked } = useSession();
  const status = useStatusOf()(id);
  const now = started[id];
  if (!source.canTriage(id)) {
    return <p className="lead">{t('The demo has no saved triage of this tender.', 'אין בהדגמה טריאז שמור של המכרז הזה.')}</p>;
  }
  if (now?.step === 'asking') {
    const { length } = now.questions;
    return (
      <>
        <p className="lead steady" role="status">
          {t(
            `The documents are read. Your company facts don’t answer everything, so there are ${length} questions before the agent judges.`,
            `המסמכים נקראו. עובדות החברה לא עונות על הכול, ולכן יש ${length} שאלות לפני ההערכה.`,
          )}
        </p>
        <button type="button" className="button" onClick={() => openRoute(questionsOf(language, under, id))}>
          {t(`Answer ${length} questions`, `לענות על ${length} שאלות`)}
        </button>
      </>
    );
  }
  return (
    <>
      <p className="lead steady" role="status">
        {status ?? t(
          'The agent reads the tender documents, asks you what your company facts don’t answer, and then judges each condition. The demo replays a triage that was saved.',
          'הסוכן קורא את מסמכי המכרז, שואל אותך על מה שחסר בעובדות החברה, ואז מעריך כל תנאי. ההדגמה מציגה טריאז שמור.',
        )}
      </p>
      <button
        type="button"
        className="button"
        disabled={now !== undefined}
        onClick={() => (checked ? startTriage(id, checked) : openRoute({ language, page: 'company', params: { for: id } }))}
      >
        {now ? t('Working', 'עובד') : t('Run triage', 'להריץ טריאז')}
      </button>
    </>
  );
}
