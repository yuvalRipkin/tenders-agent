import { createContext, use, useContext, useRef, useState } from 'react';
import type { Language } from './route.ts';
import { useSource, type TenderSource } from './data/source.ts';
import type { ChatReply, Company, Question, Refusal, Replies, Triage } from './data/types.ts';

/** A triage that was started here. Its questions stay, so that the answers can be changed. */
export type Progress =
  | { step: 'reading' }
  | { step: 'asking' | 'comparing'; questions: Question[]; replies: Replies }
  | { step: 'done'; questions: Question[]; replies: Replies; triage: Triage; judgedWith: Replies };

/** The conversation with the agent. */
export interface Talk {
  turns: { said: string; reply: Extract<ChatReply, { text: string }> }[];
  /** A message that has no answer yet, and why it got none. */
  open?: { said: string; state: 'waiting' | 'failed' | Refusal };
}

/** What happened since the app was opened. Nothing of it is kept. Only `say` sends something. */
export interface Session {
  /** By number of the tender. */
  started: Readonly<Record<string, Progress>>;
  startTriage: (tenderId: string, company: Company) => void;
  /** Keeps an answer, so that it is still there after leaving the questions. */
  keepReplies: (tenderId: string, replies: Replies) => void;
  judge: (tenderId: string, replies: Replies, company: Company) => void;
  /** Only when it was changed. `useCompany` gives the facts of now. */
  changed: Company | undefined;
  /** The facts of now, once the person has looked at them and saved them. */
  checked: Company | undefined;
  saveCompany: (company: Company) => void;
  talk: Talk;
  /** `about` is the tender whose page the person came from. */
  say: (message: string, language: Language, about?: string) => void;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('There is no SessionContext around this component.');
  return session;
}

export function useCompany(): Company {
  const source = useSource();
  const { changed } = useSession();
  return changed ?? use(source.company());
}

export function useNewSession(source: TenderSource): Session {
  const [started, setStarted] = useState<Session['started']>({});
  const [changed, setChanged] = useState<Company>();
  const [checked, setChecked] = useState(false);
  const [talk, setTalk] = useState<Talk>({ turns: [] });
  // An answer of the agent can arrive long after the page was drawn, so this always has the newest one.
  const newest = useRef(started);
  const put = (id: string, progress: Progress | undefined) => {
    const others = Object.entries(newest.current).filter(([one]) => one !== id);
    newest.current = Object.fromEntries(progress ? [...others, [id, progress]] : others);
    setStarted(newest.current);
  };

  const startTriage = (id: string, company: Company) => {
    put(id, { step: 'reading' });
    source.read(id, company).then(
      (questions) => put(id, { step: 'asking', questions, replies: {} }),
      (error: unknown) => {
        console.error(error);
        // Back to the button, so that the person can try again.
        put(id, undefined);
      },
    );
  };

  return {
    started,
    changed,
    checked: checked ? changed : undefined,
    talk,
    startTriage,
    keepReplies(id, replies) {
      const now = started[id];
      if (now?.step === 'asking' || now?.step === 'done') put(id, { ...now, replies });
    },
    judge(id, replies, company) {
      const now = started[id];
      if (!now || now.step === 'reading') return;
      const { questions } = now;
      put(id, { step: 'comparing', questions, replies });
      source.judge(id, replies, company).then(
        (triage) => put(id, { step: 'done', questions, replies, triage, judgedWith: replies }),
        (error: unknown) => {
          console.error(error);
          put(id, { step: 'asking', questions, replies });
        },
      );
    },
    saveCompany(company) {
      setChanged(company);
      setChecked(true);
    },
    say(message, language, about) {
      const { chat } = source;
      if (!chat || talk.open?.state === 'waiting') return;
      const { turns } = talk;
      setTalk({ turns, open: { said: message, state: 'waiting' } });
      (async () => {
        const before = changed ?? await source.company();
        // What the page shows is what the agent knows. Answers that were changed since count once they were judged.
        const done = Object.values(newest.current).find((one) => one.step === 'done');
        const reply = await chat.say(message, before, language, { openTender: about ?? null, replies: done?.judgedWith ?? null });
        if ('refused' in reply) return setTalk({ turns, open: { said: message, state: reply.refused } });
        if (reply.company !== before) setChanged(reply.company);
        setTalk({ turns: [...turns, { said: message, reply }] });
        // One that is already there goes on where it was.
        if (reply.starts && !newest.current[reply.starts]) startTriage(reply.starts, reply.company);
      })().catch((error: unknown) => {
        console.error(error);
        setTalk({ turns, open: { said: message, state: 'failed' } });
      });
    },
  };
}
