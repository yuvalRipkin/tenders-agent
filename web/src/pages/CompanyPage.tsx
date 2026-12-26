import { useState, type ReactNode } from 'react';
import { BackLink } from '../components/BackLink.tsx';
import { ReplyChoice } from '../components/ReplyChoice.tsx';
import { useSource } from '../data/source.ts';
import type { Company, Words } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { goBack, type Route } from '../route.ts';
import { useCompany, useSession } from '../session.ts';
import { useCompanyParts } from './use-company-parts.ts';

/** The facts that every tender is compared with. `triageOf` is the tender whose triage starts after saving. */
export function CompanyPage(props: { triageOf: string | undefined }) {
  const company = useCompany();
  const { talk } = useSession();
  const isWaiting = talk.open?.state === 'waiting';
  return <CompanyForm key={String(isWaiting)} company={company} isWaiting={isWaiting} {...props} />;
}

function CompanyForm({ triageOf, company, isWaiting }: { triageOf: string | undefined; company: Company; isWaiting: boolean }) {
  const { t, language } = useLanguage();
  const { saveCompany, startTriage, started } = useSession();
  // A return to this page must not start a triage again that is running or done.
  const toStart = triageOf && !started[triageOf] ? triageOf : undefined;
  const [facts, setFacts] = useState(company);
  const { chat } = useSource();
  const parts = useCompanyParts();
  const back: Route = { language, page: 'triage', ...(triageOf ? { tenderId: triageOf } : {}), params: {} };
  const change = (some: Partial<Company>) => setFacts((all) => ({ ...all, ...some }));
  const { staff, projects, turnover, approvals, other } = facts;
  const approval = (key: keyof Company['approvals'], name: string) => (
    <div className="approval">
      <p>{name}</p>
      <ReplyChoice label={name} chosen={approvals[key]} onChoose={(reply) => change({ approvals: { ...approvals, [key]: reply } })} />
    </div>
  );
  return (
    <>
      <BackLink to={back} />
      <h1>{t('Your company', 'החברה שלך')}</h1>
      <p className="lead">
        {t(
          'The agent compares each tender with these facts, so check them once. This example is a made-up company.' + (chat ? ' You can also change them by writing to the agent.' : ''),
          'הסוכן משווה כל מכרז לעובדות האלה, ולכן צריך לבדוק אותן פעם אחת. הדוגמה כאן היא חברה בדויה.' + (chat ? ' אפשר גם לשנות אותן בכתיבה לסוכן.' : ''),
        )}
      </p>
      <form
        className="company"
        onSubmit={(event) => {
          event.preventDefault();
          saveCompany(facts);
          if (toStart) startTriage(toStart, facts);
          goBack(back);
        }}
      >
        {/* The agent may be changing the same facts. Its answer brings a form with the new ones. */}
        <fieldset disabled={isWaiting}>
          <Part name={parts.founded}>
            <div className="fields"><Field name={t('Year', 'שנה')} size="third" numeric pattern="(1[89]|20)[0-9]{2}" value={facts.founded} onChange={(founded) => change({ founded })} /></div>
          </Part>
          <Part name={parts.turnover}>
            <div className="fields">
              {turnover.map(({ year, nis }, index) => (
                <Field key={year} name={String(year)} size="third" numeric pattern={MONEY} value={nis} onChange={(value) => change({ turnover: turnover.with(index, { year, nis: value }) })} />
              ))}
            </div>
          </Part>
          <Part name={parts.staff}>
            <Several
              items={staff}
              empty={{ role: '', count: '', detail: '' }}
              nameOf={({ role }) => role}
              add={t('Add a role', 'להוסיף תפקיד')}
              onChange={(all) => change({ staff: all })}
              fields={(one, set) => (
                <>
                  <Field name={t('Role', 'תפקיד')} size="most" required value={one.role} onChange={(role) => set({ ...one, role })} />
                  <Field name={t('How many', 'כמה')} size="third" numeric required pattern="[0-9]{1,6}" value={one.count} onChange={(count) => set({ ...one, count })} />
                  <Field name={t('Experience and education', 'ניסיון והשכלה')} value={one.detail} onChange={(detail) => set({ ...one, detail })} />
                </>
              )}
            />
          </Part>
          <Part name={parts.certificates}>
            <div className="fields"><Field name={t('Names', 'שמות')} value={facts.certificates} onChange={(certificates) => change({ certificates })} /></div>
          </Part>
          <Part name={parts.projects}>
            <Several
              items={projects}
              empty={{ customer: '', customerType: '', what: '', years: '', nis: '' }}
              nameOf={({ customer }) => customer}
              add={t('Add a project', 'להוסיף פרויקט')}
              onChange={(all) => change({ projects: all })}
              fields={(one, set) => (
                <>
                  <Field name={t('Customer', 'לקוח')} required value={one.customer} onChange={(customer) => set({ ...one, customer })} />
                  <Field name={t('Kind of customer', 'סוג הלקוח')} required value={one.customerType} onChange={(customerType) => set({ ...one, customerType })} />
                  <Field name={t('What you did', 'מה נעשה')} required value={one.what} onChange={(what) => set({ ...one, what })} />
                  <Field name={t('Years', 'שנים')} size="half" required pattern=".*(19|20)[0-9]{2}.*" value={one.years} onChange={(years) => set({ ...one, years })} />
                  <Field name={t('Value in shekels', 'היקף בשקלים')} size="half" numeric pattern={MONEY} value={one.nis} onChange={(nis) => set({ ...one, nis })} />
                </>
              )}
            />
          </Part>
          <Part name={parts.approvals}>
            {approval('registered', t('Registered in Israel', 'רשומה בישראל'))}
            {approval('books', t('Valid bookkeeping certificate', 'אישור ניהול פנקסים בתוקף'))}
            {approval('clearance', t('Security clearance', 'סיווג ביטחוני'))}
          </Part>
          <Part name={parts.other}>
            <Several
              items={other}
              empty=""
              nameOf={(fact) => fact}
              add={t('Add a fact', 'להוסיף עובדה')}
              onChange={(all) => change({ other: all })}
              fields={(fact, set) => <Field name={t('Fact', 'עובדה')} required value={fact} onChange={set} />}
            />
          </Part>
          <p className="note">
            {t(
              'Leave empty what you don’t know. The demo keeps changes only until you close the page, and they don’t change its saved triages.',
              'מה שלא ידוע אפשר להשאיר ריק. ההדגמה שומרת שינויים רק עד שסוגרים את הדף, והם לא משנים את הטריאזים השמורים.',
            )}
          </p>
          {chat && (
            <p className="note">
              {t(
                `When you write to the agent, these details go to a model of ${chat.provider} too.`,
                `כשכותבים לסוכן, גם הפרטים האלה נשלחים למודל של ${chat.provider}.`,
              )}
            </p>
          )}
          {isWaiting && <p className="note" role="status">{t('The agent is answering you. You can save after that.', 'הסוכן עונה לך עכשיו. אפשר לשמור אחר כך.')}</p>}
          <button type="submit" className="button">{toStart ? t('Save and run triage', 'לשמור ולהריץ טריאז') : t('Save', 'לשמור')}</button>
        </fieldset>
      </form>
    </>
  );
}

const MONEY = '[0-9][0-9,]*';
const NOT_BLANK = '.*\\S.*';

function Part({ name, children }: { name: string; children: ReactNode }) {
  return <section><h2>{name}</h2>{children}</section>;
}

function Field({ name, value, onChange, size, numeric = false, required = false, pattern }: {
  name: string;
  value: Words;
  onChange: (value: string) => void;
  /** The whole line when it is left out. */
  size?: 'third' | 'half' | 'most';
  numeric?: boolean;
  required?: boolean;
  pattern?: string;
}) {
  const { pick } = useLanguage();
  return (
    <label className={size}>
      <span>{name}</span>
      <input value={pick(value)} inputMode={numeric ? 'numeric' : undefined} autoComplete="off" maxLength={200} required={required} pattern={pattern ?? (required ? NOT_BLANK : undefined)} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

/** Items that can be added and removed. */
function Several<Item>({ items, empty, nameOf, add, fields, onChange }: {
  items: Item[];
  empty: Item;
  nameOf: (item: Item) => Words;
  add: string;
  fields: (item: Item, set: (item: Item) => void) => ReactNode;
  onChange: (items: Item[]) => void;
}) {
  const { t, pick } = useLanguage();
  return (
    <>
      {items.map((item, index) => (
        <div key={index} className="item">
          <div className="fields">{fields(item, (changed) => onChange(items.with(index, changed)))}</div>
          <button type="button" className="link" onClick={() => onChange(items.toSpliced(index, 1))}>
            {t('Remove', 'להסיר')} <span className="hidden">{pick(nameOf(item))}</span>
          </button>
        </div>
      ))}
      <button type="button" className="button quiet" onClick={() => onChange([...items, empty])}>{add}</button>
    </>
  );
}
