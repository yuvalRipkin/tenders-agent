import { use, type ReactNode } from 'react';
import { BUSINESS_TYPES, isBusinessType, type BusinessType } from '../business-types.ts';
import { Choices } from '../components/Choices.tsx';
import { TenderRow } from '../components/TenderRow.tsx';
import { useReason } from '../components/use-reason.ts';
import { useSource } from '../data/source.ts';
import type { Judgment, Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { replaceRoute, type Route } from '../route.ts';

const SHOWN_AT_FIRST = 20;
const TABS = ['match', 'unclear', 'reject'] as const;
type Tab = (typeof TABS)[number];
const VERDICTS: Record<Tab, Judgment['verdict'][]> = { match: ['match'], unclear: ['unclear', 'not-judged'], reject: ['reject', 'excluded'] };
const scoreOf = ({ judgment }: Tender) => ('score' in judgment ? judgment.score : -1);

const isKnown = (type: string | undefined): type is 'all' | 'none' | BusinessType =>
  type !== undefined && (type === 'all' || type === 'none' || isBusinessType(type));

export function Tenders({ route }: { route: Route }) {
  const { language, t, pick } = useLanguage();
  const type = isKnown(route.params.type) ? route.params.type : 'company';
  // No `all` or `tab` left over, because they are about another list.
  const choose = (value: string) => replaceRoute({ ...route, params: value === 'company' ? {} : { type: value } });

  const picker = (
    <div className="picker">
      <label htmlFor="type">{t('Type of business', 'סוג העסק')}</label>
      {/* A new element for each language, because Safari on iPhone keeps showing the old words of a closed list. */}
      <select key={language} id="type" value={type} onChange={(event) => choose(event.target.value)}>
        <option value="company">{t('Your company: software and cyber', 'החברה שלך: תוכנה וסייבר')}</option>
        <option value="all">{t('Every type', 'כל הסוגים')}</option>
        {Object.entries(BUSINESS_TYPES).map(([key, name]) => <option key={key} value={key}>{pick(name)}</option>)}
        <option value="none">{t('Not sorted', 'לא מוינו')}</option>
      </select>
    </div>
  );
  return type === 'company' ? <ForCompany route={route} picker={picker} /> : <ByType route={route} type={type} picker={picker} />;
}

/** What the agent decided for the company, with scores and reasons. */
function ForCompany({ route, picker }: { route: Route; picker: ReactNode }) {
  const { t, date } = useLanguage();
  const { readOn, tenders, notListed } = use(useSource().tenders());
  const reasonOf = useReason();
  const tab = TABS.find((one) => one === route.params.tab) ?? 'match';
  const inTab = (one: Tab) => tenders.filter((tender) => VERDICTS[one].includes(tender.judgment.verdict));
  const found = inTab(tab).sort((a, b) => scoreOf(b) - scoreOf(a) || a.closesAt.localeCompare(b.closesAt));
  const names: Record<Tab, string> = { match: t('fit', 'מתאימים'), unclear: t('to check', 'לבדיקה'), reject: t('rejected', 'נדחו') };
  const matches = inTab('match').length;
  const excluded = tenders.filter((tender) => tender.judgment.verdict === 'excluded').length;
  const { pastDeadline, noDeadline } = notListed;

  return (
    <>
      <h1>{t(`${matches} tenders fit your company`, `${matches} מכרזים מתאימים לחברה שלך`)}</h1>
      <p className="lead">{t(`Read from mr.gov.il on ${date(readOn)}`, `נקראו מ-mr.gov.il ב-${date(readOn)}`)}</p>
      {picker}
      <Choices
        choices={TABS.map((key) => ({ key, count: inTab(key).length, name: names[key] }))}
        chosen={tab}
        onChoose={(key) => replaceRoute({ ...route, params: key === 'match' ? {} : { tab: key } })}
      />
      <List route={route} tenders={found} row={(tender) => <TenderRow key={tender.id} tender={tender} text={reasonOf(tender)} score />} />
      <p className="note">
        {tab === 'reject'
          ? t(
              `The last ${excluded} were removed by the words in your profile, before the model. ${pastDeadline + noDeadline} more are not listed: ${pastDeadline} past their deadline and ${noDeadline} with no deadline.`,
              `${excluded} האחרונים הוסרו לפי המילים בפרופיל שלך, לפני המודל. ${pastDeadline + noDeadline} נוספים לא מופיעים: ${pastDeadline} שהמועד שלהם עבר ו-${noDeadline} בלי מועד.`,
            )
          : t('A score is the agent’s estimate, out of 100. English titles and reasons are translated.', 'הציון הוא הערכה של הסוכן, מתוך 100.')}
      </p>
    </>
  );
}

/** Every tender of a type. Without scores, because the agent judged for one company only. */
function ByType({ route, type, picker }: { route: Route; type: 'all' | 'none' | BusinessType; picker: ReactNode }) {
  const { t, pick } = useLanguage();
  const { tenders } = use(useSource().tenders());
  const found = tenders.filter(({ types }) => type === 'all' || (type === 'none' ? types.length === 0 : types.includes(type)));
  return (
    <>
      <h1>{t(`${found.length} tenders`, `${found.length} מכרזים`)}</h1>
      <p className="lead">{t('No scores here: the agent has judged only for a software company', 'בלי ציונים: הסוכן שפט רק עבור חברת תוכנה')}</p>
      {picker}
      <div className="choices" />
      <List route={route} tenders={found} row={(tender) => <TenderRow key={tender.id} tender={tender} text={pick(tender.publisher)} />} />
      <p className="note">
        {t(
          'A model sorted the tenders into types, and nobody has checked it yet. A tender can have up to three.',
          'מודל מיין את המכרזים לסוגים, ואף אדם עוד לא בדק את זה. למכרז יכולים להיות עד שלושה סוגים.',
        )}
      </p>
    </>
  );
}

function List({ route, tenders, row }: { route: Route; tenders: Tender[]; row: (tender: Tender) => ReactNode }) {
  const { t } = useLanguage();
  const cut = tenders.length > SHOWN_AT_FIRST && route.params.show !== 'all';
  return (
    <>
      <ul className="rows">{(cut ? tenders.slice(0, SHOWN_AT_FIRST) : tenders).map(row)}</ul>
      {cut && (
        <button type="button" className="button quiet" onClick={() => replaceRoute({ ...route, params: { ...route.params, show: 'all' } })}>
          {t(`Show all ${tenders.length}`, `להציג את כל ה-${tenders.length}`)}
        </button>
      )}
    </>
  );
}
