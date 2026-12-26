import { use, useEffect, useRef, useState } from 'react';
import { Markdown } from '../components/Markdown.tsx';
import { useSource } from '../data/source.ts';
import type { Text } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { useSession, type Talk } from '../session.ts';

const EXAMPLES: Text[] = [
  { en: 'Which cyber tenders are open?', he: 'אילו מכרזי סייבר פתוחים?' },
  { en: 'What closes in the next two weeks?', he: 'מה נסגר בשבועיים הקרובים?' },
  { en: 'We hired five developers this month', he: 'גייסנו החודש חמישה מפתחים' },
  { en: 'What do you know about my company?', he: 'מה כתוב אצלך על החברה שלי?' },
];
/** The most that the agent reads. */
const MAX_LENGTH = 1000;

/** The real conversation. The agent answers with a model, and remembers what was said before. */
export function Conversation({ provider }: { provider: string }) {
  const { t, pick, language } = useLanguage();
  const { tenders } = use(useSource().tenders());
  const { talk: { turns, open }, say } = useSession();
  const [text, setText] = useState('');
  const newest = useRef<HTMLElement>(null);
  const seen = useRef(turns.length + (open ? 1 : 0));
  const count = turns.length + (open ? 1 : 0);
  useEffect(() => {
    if (count > seen.current) newest.current?.scrollIntoView({ block: 'start' });
    seen.current = count;
  }, [count]);
  const isWaiting = open?.state === 'waiting';
  const send = (message: string) => {
    if (isWaiting || !message.trim()) return;
    say(message.trim(), language);
    setText('');
  };
  const label = t('Write to the agent', 'לכתוב לסוכן');
  return (
    <div className="talk">
      <div className="turns" aria-live="polite">
        {turns.map(({ said, reply }, index) => {
          const isLast = index === turns.length - 1 && !open;
          return (
            <section key={index} ref={isLast ? newest : undefined}>
              <Said text={said} />
              <div className="bubble">
                <Markdown text={reply.text} tenders={tenders} />
                {isLast && reply.asksYes && (
                  <div className="yes-no">
                    <button type="button" className="button" onClick={() => send(t('Yes', 'כן'))}>{t('Yes, save', 'כן, לשמור')}</button>
                    <button type="button" className="button quiet" onClick={() => send(t('No', 'לא'))}>{t('No', 'לא')}</button>
                  </div>
                )}
              </div>
            </section>
          );
        })}
        {open && (
          <section key={turns.length} ref={newest}>
            <Said text={open.said} />
            <div className="bubble">
              <p className="muted"><Status state={open.state} /></p>
              {open.state !== 'waiting' && open.state !== 'too_many_messages' && <button type="button" className="link" onClick={() => send(open.said)}>{t('Send again', 'לשלוח שוב')}</button>}
            </div>
          </section>
        )}
        {count === 0 && (
          <ul className="rows examples">
            {EXAMPLES.map((one) => <li key={one.en}><button type="button" className="row" onClick={() => send(pick(one))}>{pick(one)}</button></li>)}
          </ul>
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send(text);
        }}
      >
        <textarea
          rows={1}
          aria-label={label}
          placeholder={label}
          value={text}
          maxLength={MAX_LENGTH}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // On a phone, Enter is the only way to a new line.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || window.matchMedia('(pointer: coarse)').matches) return;
            event.preventDefault();
            send(text);
          }}
        />
        <button type="submit" className="button" disabled={isWaiting}>{t('Send', 'לשלוח')}</button>
      </form>
      <p className="note">
        {t(
          `Your messages and the company details go to a model of ${provider}, so leave out personal details. We delete the conversation after 30 minutes without a message.`,
          `ההודעות ופרטי החברה נשלחים למודל של ${provider}, ולכן לא כדאי לכתוב פרטים אישיים. אצלנו השיחה נמחקת אחרי 30 דקות בלי הודעה.`,
        )}
      </p>
    </div>
  );
}

/** A message of the person, on the side of the page where a line ends. */
function Said({ text }: { text: string }) {
  const { t } = useLanguage();
  return <h2 className="bubble mine" dir="auto"><span className="hidden">{t('Your message: ', 'ההודעה שלך: ')}</span>{text}</h2>;
}

function Status({ state }: { state: NonNullable<Talk['open']>['state'] }) {
  const { t } = useLanguage();
  return {
    waiting: t('Looking for an answer…', 'מחפש תשובה…'),
    failed: t('This message got no answer.', 'ההודעה הזו לא קיבלה תשובה.'),
    busy: t('Many people are asking right now.', 'הרבה אנשים שואלים כרגע.'),
    ended: t('The agent deleted this conversation and does not remember the messages above. You can start a new one.', 'הסוכן מחק את השיחה הזו ולא זוכר את ההודעות שלמעלה. אפשר להתחיל שיחה חדשה.'),
    company: t('The agent cannot use the company details. Check the years, and shorten long texts.', 'הסוכן לא יכול להשתמש בפרטי החברה. כדאי לבדוק את השנים ולקצר טקסטים ארוכים.'),
    too_many_messages: t('That was the last message for today. You can go on tomorrow.', 'זו הייתה ההודעה האחרונה להיום. אפשר להמשיך מחר.'),
  }[state];
}
