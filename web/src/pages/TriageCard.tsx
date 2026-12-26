import { useState, type ReactNode } from 'react';
import { Choices } from '../components/Choices.tsx';
import type { Finding, Findings, Triage } from '../data/types.ts';
import { useLanguage } from '../language.ts';

type Section = 'conditions' | 'dates' | 'papers' | 'scoring' | 'risks';

/** Everything that was found in the documents of a tender, each with its quote and page. */
export function TriageCard({ triage, children }: { triage: Triage; children?: ReactNode }) {
  const { t, pick } = useLanguage();
  const [section, setSection] = useState<Section>('conditions');
  const { conditions: { notMet, unknown, met }, dates, papers, scoring, risks } = triage;
  const content: Record<Section, ReactNode> = {
    conditions: (
      <>
        <Group head={`${notMet.total} ${t('not met', notMet.total === 1 ? 'לא מתקיים' : 'לא מתקיימים')}`} findings={notMet} alert />
        <Group head={`${unknown.total} ${t('to check', 'לבדיקה')}`} findings={unknown} />
        <Group head={`${met.total} ${t('met', met.total === 1 ? 'מתקיים' : 'מתקיימים')}`} findings={met} />
      </>
    ),
    dates: dates.total > 0
      ? <Group findings={dates} />
      : <p className="note">{t('No dates were found in the documents. The closing date above is from the official page.', 'לא נמצאו מועדים במסמכים. מועד הסגירה שלמעלה הוא מהעמוד הרשמי.')}</p>,
    papers: (
      <>
        <Group head={t('Submit with the offer', 'לצרף להצעה')} findings={papers.withOffer} />
        <p className="note">
          {papers.ifAsked > 0
            ? t(`${papers.ifAsked} more only if asked, and ${papers.fromWinner} only from the winner.`, `עוד ${papers.ifAsked} רק אם יבקשו, ו-${papers.fromWinner} רק מהזוכה.`)
            : t(`${papers.fromWinner} more only from the winner.`, `עוד ${papers.fromWinner} רק מהזוכה.`)}
        </p>
      </>
    ),
    scoring: <Group findings={scoring} />,
    risks: <Group findings={risks} />,
  };
  return (
    <>
      <p className="verdict">{pick(triage.verdict)}</p>
      {children}
      <Choices<Section>
        choices={[
          { key: 'conditions', count: notMet.total + unknown.total + met.total, name: t('conditions', 'תנאי סף') },
          { key: 'dates', count: dates.total, name: t('dates', 'מועדים') },
          { key: 'papers', count: papers.withOffer.total + papers.ifAsked + papers.fromWinner, name: t('papers', 'ניירות') },
          { key: 'scoring', count: scoring.total, name: t('scoring rules', 'כללי ניקוד') },
          { key: 'risks', count: risks.total, name: t('risks', 'סיכונים') },
        ]}
        chosen={section}
        onChoose={setSection}
      />
      <div key={section}>{content[section]}</div>
      <p className="note last">
        {t(
          'This triage is experimental and can miss things. It compares the tender with a made-up company. Check the official page before you submit.',
          'הטריאז ניסיוני ויכול לפספס דברים. הוא משווה את המכרז לחברה בדויה. לפני הגשה יש לבדוק בעמוד הרשמי.',
        )}
      </p>
    </>
  );
}

function Group({ head, findings: { total, items }, alert = false }: { head?: string; findings: Findings; alert?: boolean }) {
  const { t } = useLanguage();
  if (total === 0) return null;
  return (
    <section className="group">
      {head && <h3 className={alert ? 'alert' : undefined}>{head}</h3>}
      <div className="rows">{items.map((finding) => <Item key={finding.text.en} finding={finding} />)}</div>
      {items.length < total && <p className="note">{t(`The demo shows ${items.length} of ${total}.`, `ההדגמה מציגה ${items.length} מתוך ${total}.`)}</p>}
    </section>
  );
}

function Item({ finding }: { finding: Finding }) {
  const { t, pick, date } = useLanguage();
  return (
    <details name="finding">
      <summary>
        <span>
          {finding.when && <b className="day">{date(finding.when)}</b>}
          {pick(finding.text)}
        </span>
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 6l5 5 5-5" /></svg>
      </summary>
      <div className="evidence">
        {finding.basis && <p>{pick(finding.basis)}</p>}
        {finding.why && <p>{pick(finding.why)}</p>}
        {finding.missing && <p>{t('Still needed: ', 'חסר: ')}{pick(finding.missing)}</p>}
        <blockquote dir="rtl" lang="he">{finding.quote}</blockquote>
        <p className="note">{pick(finding.source)}</p>
      </div>
    </details>
  );
}
