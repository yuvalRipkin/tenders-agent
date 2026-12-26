import { createContext, use, useContext, useState } from 'react';
import { plain } from './data/plain.ts';
import { useSource, type TenderSource } from './data/source.ts';
import type { AgentReply, Company, Question, Replies, Triage, Words } from './data/types.ts';

/** A triage that was started here. Its questions stay, so that the answers can be changed. */
export type Progress =
  | { step: 'reading' }
  | { step: 'asking' | 'comparing'; questions: Question[]; replies: Replies }
  | { step: 'done'; questions: Question[]; replies: Replies; triage: Triage };

/** A talk that changes the company facts. */
export interface Talk {
  turns: { said: Words; reply: AgentReply }[];
  /** The facts before the talk. None once they were changed in another way too. */
  before?: Company | undefined;
  state: 'open' | 'waiting' | 'not-understood' | 'failed' | 'undone';
}

/** What happened since the app was opened. Nothing of it is kept or sent. */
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
  say: (message: string, company: Company) => void;
  undoTalk: () => void;
  endTalk: () => void;
}

const NEW_TALK: Talk = { turns: [], state: 'open' };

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
  const [talk, setTalk] = useState(NEW_TALK);
  const put = (id: string, progress: Progress | undefined) => setStarted((all) => {
    const { [id]: old, ...rest } = all;
    return progress ? { ...rest, [id]: progress } : old ? rest : all;
  });

  return {
    started,
    changed,
    checked: checked ? changed : undefined,
    talk,
    startTriage(id, company) {
      put(id, { step: 'reading' });
      source.read(id, company).then(
        (questions) => put(id, { step: 'asking', questions, replies: {} }),
        (error: unknown) => {
          console.error(error);
          // Back to the button, so that the person can try again.
          put(id, undefined);
        },
      );
    },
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
        (triage) => put(id, { step: 'done', questions, replies, triage }),
        (error: unknown) => {
          console.error(error);
          put(id, { step: 'asking', questions, replies });
        },
      );
    },
    saveCompany(company) {
      setChanged(company);
      setChecked(true);
      // To undo the talk now would also undo what was just saved.
      setTalk(({ turns, state }) => ({ turns, state }));
    },
    say(message, company) {
      if (talk.state === 'waiting' || talk.state === 'undone') return;
      setTalk({ ...talk, state: 'waiting' });
      const suggestion = (talk.turns.at(-1)?.reply ?? source.updateStart).suggestion;
      const said = suggestion && [suggestion.en, suggestion.he].some((one) => plain(one) === plain(message)) ? suggestion : message;
      source.update(message, talk.turns.length, company).then(
        (reply) => {
          if (!reply) {
            setTalk({ ...talk, state: 'not-understood' });
            return;
          }
          if (reply.company) setChanged(reply.company);
          setTalk({ turns: [...talk.turns, { said, reply }], before: talk.turns.length === 0 ? company : talk.before, state: 'open' });
        },
        (error: unknown) => {
          console.error(error);
          setTalk({ ...talk, state: 'failed' });
        },
      );
    },
    undoTalk() {
      if (!talk.before) return;
      setChanged(talk.before);
      setTalk({ ...talk, state: 'undone' });
    },
    endTalk: () => setTalk(NEW_TALK),
  };
}
