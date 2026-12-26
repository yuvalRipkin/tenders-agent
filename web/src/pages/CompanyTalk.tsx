import { useEffect, useRef } from 'react';
import { useSource } from '../data/source.ts';
import type { AgentReply, Words } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf } from '../route.ts';
import { useCompany, useSession } from '../session.ts';
import { useCompanyParts } from './use-company-parts.ts';

export const UPDATE = { en: 'Update my company details', he: 'לעדכן את פרטי החברה שלי' };

/** Changing the company facts by writing. The agent lists what it changed and asks for what is missing. */
export function CompanyTalk() {
  const { t, pick, language } = useLanguage();
  const { updateStart } = useSource();
  const { talk: { turns, before, state }, say, undoTalk, endTalk } = useSession();
  const company = useCompany();
  const end = useRef<HTMLDivElement>(null);
  const atStart = useRef(turns.length);
  useEffect(() => {
    if (turns.length > atStart.current) end.current?.scrollIntoView({ block: 'nearest' });
  }, [turns.length]);
  const last = turns.at(-1)?.reply ?? updateStart;
  const label = t('Your reply', 'התשובה שלך');
  const status = {
    open: '',
    waiting: '',
    'not-understood': t('The demo understands only its example text.', 'ההדגמה מבינה רק את טקסט הדוגמה.'),
    failed: t('The message was not sent. Try again.', 'ההודעה לא נשלחה. אפשר לנסות שוב.'),
    undone: t('Undone. Your company details are as they were.', 'העדכון בוטל. פרטי החברה חזרו למה שהיו.'),
  }[state];
  return (
    <>
      <div className="talk" aria-live="polite">
        <Turn said={UPDATE} reply={updateStart} />
        {turns.map((turn, index) => <Turn key={index} {...turn} />)}
      </div>
      <div ref={end} className="talk-end">
        {!last.done && state !== 'undone' && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const message = new FormData(event.currentTarget).get('message');
              if (typeof message === 'string' && message.trim()) say(message.trim(), company);
            }}
          >
            {/* A new field for each turn, with the next example in it. */}
            <textarea key={`${turns.length} ${language}`} name="message" aria-label={label} placeholder={label} defaultValue={last.suggestion && pick(last.suggestion)} maxLength={2000} />
            <button type="submit" className="button">{t('Send', 'לשלוח')}</button>
          </form>
        )}
        <p role="status" className="muted">{status}</p>
        <div className="links">
          {turns.length > 0 && <a className="link" href={hrefOf({ language, page: 'company', params: {} })}>{t('See your company details', 'לראות את פרטי החברה')}</a>}
          {before && state !== 'undone' && <button type="button" className="link" onClick={undoTalk}>{t('Undo', 'לבטל את העדכון')}</button>}
          <a className="link" href={hrefOf({ language, page: 'agent', params: {} })} onClick={endTalk}>{t('Ask something else', 'לשאול משהו אחר')}</a>
        </div>
      </div>
    </>
  );
}

function Turn({ said, reply: { text, changes } }: { said: Words; reply: AgentReply }) {
  const { pick } = useLanguage();
  const parts = useCompanyParts();
  return (
    <section>
      <h2 dir="auto">{pick(said)}</h2>
      {changes.length > 0 && (
        <dl>
          {changes.map((change) => <div key={change.part}><dt>{parts[change.part]}</dt><dd>{pick(change.text)}</dd></div>)}
        </dl>
      )}
      <p>{pick(text)}</p>
    </section>
  );
}
