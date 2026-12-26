import type { TenderSource } from './source.ts';
import type { Answer, Runs, TenderList, Triage } from './types.ts';

/** This triage is done too, but the demo shows it only after a press on the button. */
const TO_REPLAY = '4000626416';
const STEP_MS = 1400;

/** Loads a file once, when it is first needed. A failed load is tried again the next time. */
function once<T>(load: () => Promise<{ default: unknown }>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  return () => {
    loaded ??= load().then(
      (file) => file.default as T,
      (error: unknown) => {
        loaded = undefined;
        throw error;
      },
    );
    return loaded;
  };
}

/** The same question, whatever its spaces, capitals and punctuation. */
const plain = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function savedSource(stepMs = STEP_MS): TenderSource {
  const tenders = once<TenderList>(() => import('./saved/tenders.json'));
  const allTriages = once<Triage[]>(() => import('./saved/triages.json'));
  const answers = once<Answer[]>(() => import('./saved/answers.json'));
  const runs = once<Runs>(() => import('./saved/runs.json'));
  const triages = derived(allTriages, (all) => all.filter((one) => one.tenderId !== TO_REPLAY));
  const questions = derived(answers, (all) => all.map((one) => one.question));
  const asked = new Map<string, Promise<Answer | null>>();
  const wait = () => new Promise((resolve) => setTimeout(resolve, stepMs));

  return {
    tenders,
    triages,
    questions,
    runs,
    canTriage: (id) => id === TO_REPLAY,
    async triage(id, onStep) {
      onStep('reading');
      const [all] = await Promise.all([allTriages(), wait()]);
      onStep('comparing');
      await wait();
      const triage = all.find((one) => one.tenderId === id);
      if (!triage) throw new Error(`There is no saved triage of ${id}.`);
      return triage;
    },
    ask(question) {
      const key = plain(question);
      let answer = asked.get(key);
      if (!answer) {
        answer = answers().then((all) => all.find((one) => plain(one.question.en) === key || plain(one.question.he) === key) ?? null);
        asked.set(key, answer);
        answer.catch(() => asked.delete(key));
      }
      return answer;
    },
  };
}

/** A part of a file, as one promise for each load of the file. */
function derived<T, U>(load: () => Promise<T>, change: (value: T) => U): () => Promise<U> {
  let from: Promise<T> | undefined;
  let result: Promise<U> | undefined;
  return () => {
    const now = load();
    if (!result || from !== now) {
      from = now;
      result = now.then(change);
    }
    return result;
  };
}
