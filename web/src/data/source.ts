import { createContext, useContext } from 'react';
import type { AgentReply, Answer, Company, Question, Replies, Runs, TenderList, Text, Triage } from './types.ts';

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
  /** If a message asks to change the company facts, which opens a talk instead of an answer. */
  isUpdate(message: string): boolean;
  updateStart: AgentReply;
  /** `turn` counts the messages of the talk from 0. Null when the message was not understood. */
  update(message: string, turn: number, company: Company): Promise<AgentReply | null>;
  /** Questions to suggest. */
  questions(): Promise<Text[]>;
  /** Null when there is no answer. */
  ask(question: string): Promise<Answer | null>;
  runs(): Promise<Runs>;
}

export const SourceContext = createContext<TenderSource | null>(null);

export function useSource(): TenderSource {
  const source = useContext(SourceContext);
  if (!source) throw new Error('There is no SourceContext around this component.');
  return source;
}
