import { createContext, useContext } from 'react';
import type { Answer, Runs, TenderList, Text, Triage, TriageStep } from './types.ts';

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
  triage(tenderId: string, onStep: (step: TriageStep) => void): Promise<Triage>;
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
