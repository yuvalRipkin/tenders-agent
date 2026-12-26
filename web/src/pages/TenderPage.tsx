import { use } from 'react';
import { Closing } from '../components/Closing.tsx';
import { useReason } from '../components/use-reason.ts';
import { useSource } from '../data/source.ts';
import type { Judgment, Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { canGoBack, hrefOf, type Page } from '../route.ts';
import { useSession } from '../session.ts';
import { TriageCard } from './TriageCard.tsx';
import { useTriageOf } from './use-triage.ts';

export function TenderPage({ id, under }: { id: string; under: Page }) {
  const { t, language, pick } = useLanguage();
  const tender = use(useSource().tenders()).tenders.find((one) => one.id === id);
  const triage = useTriageOf()(id);
  const back = (
    <a
      className="back"
      href={hrefOf({ language, page: under, params: {} })}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || !canGoBack()) return;
        // Back to the same list, with its filter and its place.
        event.preventDefault();
        window.history.back();
      }}
    >
      {t('Back', 'חזרה')}
    </a>
  );
  if (!tender) return <>{back}<h1>{t('This tender is not in the saved data', 'המכרז הזה לא נמצא בנתונים השמורים')}</h1></>;
  return (
    <>
      {back}
      <h1>{pick(tender.title)}</h1>
      <p className="lead">{pick(tender.publisher)}</p>
      <p className="when"><Closing tender={tender} withTime /></p>
      <p><a className="official" href={tender.url} target="_blank" rel="noopener noreferrer">{t('Official page', 'העמוד הרשמי')}</a></p>
      <Decision tender={tender} />
      <section className="triage">
        <h2>{t('Triage', 'טריאז')}</h2>
        {triage ? <TriageCard triage={triage} /> : <StartTriage id={id} />}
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

function StartTriage({ id }: { id: string }) {
  const { t } = useLanguage();
  const source = useSource();
  const { started, startTriage } = useSession();
  const step = started[id];
  if (!source.canTriage(id)) {
    return <p className="lead">{t('The demo has no saved triage of this tender.', 'אין בהדגמה טריאז שמור של המכרז הזה.')}</p>;
  }
  const text =
    step === 'reading' ? t('Reading the documents', 'קורא את המסמכים')
    : step === 'comparing' ? t('Comparing the conditions with your company', 'משווה את התנאים לחברה שלך')
    : t(
        'The agent reads the tender documents and lists the conditions, dates and papers. The demo replays a triage that was saved.',
        'הסוכן קורא את מסמכי המכרז ומפרט את התנאים, המועדים והניירות. ההדגמה מציגה טריאז שמור.',
      );
  return (
    <>
      <p className="lead steady" role="status">{text}</p>
      <button type="button" className="button" disabled={step !== undefined} onClick={() => startTriage(id)}>
        {step === undefined ? t('Run triage', 'להריץ טריאז') : t('Reading', 'קורא')}
      </button>
    </>
  );
}
