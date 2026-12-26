import { createContext, useContext } from 'react';
import type { Language } from '../route.ts';
import type { Answer, ChatReply, Company, Question, Replies, Runs, TenderList, Text, Triage } from './types.ts';

/**
 * Where the app gets everything it shows. The demo uses the saved data in `saved.ts`. A version that is
 * connected to the running agent needs only another object like this one.
 *
 * React reads these promises while it draws, so the same question must get the same promise until its
 * answer changes. That includes a promise that failed, or the app would ask again without end.
 */
export interface TenderSource {
  tenders(): Promise<TenderList>;
  /** The triages that are done. */
  triages(): Promise<Triage[]>;
  canTriage(tenderId: string): boolean;
  /** Reads the documents, and returns what has to be asked before judging. */
  read(tenderId: string, company: Company): Promise<Question[]>;
  judge(tenderId: string, replies: Replies, company: Company): Promise<Triage>;
  company(): Promise<Company>;
  /** The conversation with the agent. A host that has only files has none. */
  chat?: Chat;
  /** Questions with a saved answer, for when there is no conversation. */
  questions(): Promise<Text[]>;
  /** Null when there is no answer. */
  ask(question: string): Promise<Answer | null>;
  runs(): Promise<Runs>;
}

/** What the person sees outside the conversation, so that the agent knows it too. */
export interface Screen {
  /** The tender whose page they came from. */
  openTender: string | null;
  /** Their answers to the questions of a triage that is done. */
  replies: Replies | null;
}

export interface Chat {
  /** The company whose model reads the messages, as the page names it. */
  provider: string;
  say: (message: string, company: Company, language: Language, screen: Screen) => Promise<ChatReply>;
}

export const SourceContext = createContext<TenderSource | null>(null);

export function useSource(): TenderSource {
  const source = useContext(SourceContext);
  if (!source) throw new Error('There is no SourceContext around this component.');
  return source;
}
