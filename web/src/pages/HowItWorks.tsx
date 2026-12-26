import { use, useEffect, useState } from 'react';
import { useSource } from '../data/source.ts';
import type { Run, RunStep } from '../data/types.ts';
import { useLanguage } from '../language.ts';

const STEP_MS = 1100;
type Kind = 'waiting' | 'removed' | 'match' | 'reject' | 'unclear';

/** Where the replay is: before the first step (-1), at a step, or past the last one. */
interface Place {
  run: number;
  step: number;
  playing: boolean;
}

export function HowItWorks() {
  const { t, date, pick } = useLanguage();
  const { ranOn, runs } = use(useSource().runs());
  const [place, setPlace] = useState<Place>({ run: 0, step: -1, playing: false });
  const run = runs[place.run];

  useEffect(() => {
    if (!place.playing || !run) return;
    const timer = setTimeout(() => setPlace((now) => ({ ...now, step: now.step + 1, playing: now.step + 1 < run.steps.length })), STEP_MS);
    return () => clearTimeout(timer);
  }, [place, run]);

  if (!run) return null;
  const ended = place.step >= run.steps.length;
  const last = place.run === runs.length - 1;
  const press = () => {
    if (place.playing) setPlace({ ...place, playing: false });
    else if (ended) setPlace({ run: last ? 0 : place.run + 1, step: 0, playing: true });
    else setPlace({ ...place, step: place.step + 1, playing: true });
  };
  const button =
    place.playing ? t('Pause', 'השהיה')
    : ended ? (last ? t('Start over', 'מההתחלה') : t('Run it again', 'להריץ שוב'))
    : place.step >= 0 ? t('Continue', 'להמשיך')
    : t('Play', 'להפעיל');
  const past = run.steps.slice(0, Math.max(0, place.step));
  const cost = past.reduce((sum, { costUsd }) => sum + costUsd, 0);
  const seconds = past.reduce((sum, { ms }) => sum + ms, 0) / 1000;

  return (
    <>
      <h1>{t('This agent reads Israeli government tenders and picks the ones that fit a small software company', 'הסוכן קורא מכרזים ממשלתיים ובוחר את אלה שמתאימים לחברת תוכנה קטנה')}</h1>
      <p className="lead">
        {t(`Replay of a real run, ${date(ranOn)}. Run ${place.run + 1} of ${runs.length}`, `שחזור של הרצה אמיתית, ${date(ranOn)}. הרצה ${place.run + 1} מתוך ${runs.length}`)}
      </p>
      <div className="player">
        <button type="button" className="button" onClick={press}>{button}</button>
        <span>{t('Model cost', 'עלות המודל')} <b dir="ltr">${cost.toFixed(4)}</b></span>
        <span>{t('Time', 'זמן')} <b>{seconds.toFixed(1)}{t(' s', ' שנ׳')}</b></span>
      </div>
      <div className="replay">
        <Steps now={run.steps[place.step]?.name} />
        <Dots run={run} past={past} />
      </div>
      <p className="ending" role="status">{ended && pick(run.ending)}</p>
    </>
  );
}

function Steps({ now }: { now: RunStep['name'] | undefined }) {
  const { t } = useLanguage();
  const steps: [RunStep['name'], string, string][] = [
    ['filter', t('Filter', 'סינון'), t('Code removes what cannot fit', 'קוד מסיר את מה שלא יכול להתאים')],
    ['evaluate', t('Judge', 'שיפוט'), t('A model scores the tenders in batches', 'מודל נותן ציון למכרזים, קבוצה אחרי קבוצה')],
    ['investigate', t('Look closer', 'מבט קרוב'), t('A stronger model checks what is unclear', 'מודל חזק יותר בודק את מה שלא ברור')],
    ['compose_report', t('Report', 'דוח'), t('Code writes the report', 'קוד כותב את הדוח')],
    ['persist', t('Remember', 'זיכרון'), t('Code saves the decisions', 'קוד שומר את ההחלטות')],
  ];
  return (
    <ol className="steps">
      {steps.map(([name, title, text]) => (
        <li key={name} aria-current={name === now ? 'step' : undefined}><b>{title}</b><span className="muted">{text}</span></li>
      ))}
    </ol>
  );
}

/** One square for each tender of the run. */
function Dots({ run, past }: { run: Run; past: RunStep[] }) {
  const { t } = useLanguage();
  const removed = past.flatMap((step) => step.removed);
  const known: Kind[] = [
    ...Array<Kind>(removed.reduce((sum, { count }) => sum + count, 0)).fill('removed'),
    ...past.flatMap((step) => step.judged),
  ];
  const kinds = Array.from({ length: run.tenders }, (_, index): Kind => known[index] ?? 'waiting');
  const before = run.steps.flatMap((step) => step.removed).find(({ reason }) => reason === 'already_decided')?.count;
  const legend: [Kind, string][] = [
    ['waiting', t('Waiting', 'ממתינים')],
    ['removed', before
      ? t(`Removed by code, ${before} of them decided in the first run`, `הוסרו בקוד, ${before} מהם הוכרעו בהרצה הראשונה`)
      : t('Removed by code', 'הוסרו בקוד')],
    ['match', t('Fits', 'מתאימים')],
    ['reject', t('Rejected', 'נדחו')],
    ['unclear', t('Unclear', 'לא ברורים')],
  ];
  return (
    <div className="dots-side">
      <div className="dots" aria-hidden="true">{kinds.map((kind, index) => <span key={index} className={`dot ${kind}`} />)}</div>
      <ul className="legend">
        {legend.map(([kind, name]) => (
          <li key={kind}><span className={`dot ${kind}`} /><b>{kinds.filter((one) => one === kind).length}</b><span>{name}</span></li>
        ))}
      </ul>
    </div>
  );
}
