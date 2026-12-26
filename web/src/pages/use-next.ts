import { use } from 'react';
import { useSource } from '../data/source.ts';
import type { Text } from '../data/types.ts';
import type { Talk } from '../session.ts';
import { useTriageOf } from './use-triage.ts';

const BID: Text = { en: 'Can we bid on it?', he: 'אנחנו יכולים להגיש אליו הצעה?' };
const PAPERS: Text = { en: 'Which papers do we have to prepare?', he: 'אילו ניירות צריך להכין?' };
const DATES: Text = { en: 'Which dates matter?', he: 'אילו מועדים חשובים?' };
const RISKS: Text = { en: 'What are the risks?', he: 'מה הסיכונים?' };
const TRIAGE: Text = { en: 'Run a triage on it', he: 'תריץ עליו טריאז' };
const COMPARE: Text = { en: 'Compare the first two', he: 'תשווה בין שני הראשונים' };
const BEST: Text = { en: 'Which one is best for us, and why?', he: 'איזה מהם הכי מתאים לנו, ולמה?' };
const FIRST: Text = { en: 'Can we bid on the first one?', he: 'אנחנו יכולים להגיש לראשון?' };
const MATCHES: Text = { en: 'What fits us best right now?', he: 'מה הכי מתאים לנו עכשיו?' };
const MOST = 3;

/** What a person may want to ask next about these tenders, without what they asked about them already. */
export function useNext(): (tenderIds: readonly string[], turns: Talk['turns']) => Text[] {
  const source = useSource();
  const { tenders } = use(source.tenders());
  const triageOf = useTriageOf();
  return (ids, turns) => {
    const known = ids.filter((id) => tenders.some((one) => one.id === id));
    const [first] = known;
    if (!first) return [];
    const same = turns.filter(({ reply }) => reply.shown.join() === ids.join()).map(({ said }) => said);
    const next = known.length > 1 ? [COMPARE, FIRST, BEST]
      : triageOf(first) ? [BID, PAPERS, RISKS, DATES]
        : source.canTriage(first) ? [TRIAGE, MATCHES] : [MATCHES];
    return next.filter(({ en, he }) => !same.includes(en) && !same.includes(he)).slice(0, MOST);
  };
}
