import { createContext, useContext } from 'react';
import type { Triage, TriageStep } from './data/types.ts';

/** What happened since the app was opened, and is not in the source. */
export interface Session {
  /** By number of the tender: a triage that is running, or one that finished. */
  started: Readonly<Record<string, TriageStep | Triage>>;
  startTriage: (tenderId: string) => void;
}

export const SessionContext = createContext<Session>({ started: {}, startTriage: () => undefined });
export const useSession = () => useContext(SessionContext);
