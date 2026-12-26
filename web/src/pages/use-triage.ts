import { use } from 'react';
import { useSource } from '../data/source.ts';
import type { Triage } from '../data/types.ts';
import { useSession } from '../session.ts';

/** The finished triage of a tender, from the source or from this visit. */
export function useTriageOf(): (tenderId: string) => Triage | undefined {
  const saved = use(useSource().triages());
  const { started } = useSession();
  return (id) => {
    const here = started[id];
    return here?.step === 'done' ? here.triage : saved.find((one) => one.tenderId === id);
  };
}
