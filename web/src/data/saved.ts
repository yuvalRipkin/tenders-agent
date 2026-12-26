import type { TenderSource } from './source.ts';
import { judgeWith, toQuestion, type SavedQuestion } from './saved-questions.ts';
import { isUpdate, reply, updateStart } from './saved-talk.ts';
import { plain } from './plain.ts';
import type { Answer, Company, Runs, TenderList, Triage } from './types.ts';

/** This triage is done too, but the demo shows it only after a press on the button. */
const TO_REPLAY = '4000626416';
const STEP_MS = 1400;

/** Loads a file once, when it is first needed. A failed load stays failed until the page is opened again. */
function once<T>(load: () => Promise<{ default: unknown }>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  return () => (loaded ??= load().then((file) => file.default as T));
}

export function savedSource(stepMs = STEP_MS): TenderSource {
  const tenders = once<TenderList>(() => import('./saved/tenders.json'));
  const allTriages = once<Triage[]>(() => import('./saved/triages.json'));
  const answers = once<Answer[]>(() => import('./saved/answers.json'));
  const runs = once<Runs>(() => import('./saved/runs.json'));
  const company = once<Company>(() => import('./saved/company.json'));
  const savedQuestions = once<SavedQuestion[]>(() => import('./saved/questions.json'));
  const triages = derived(allTriages, (all) => all.filter((one) => one.tenderId !== TO_REPLAY));
  const questions = derived(answers, (all) => all.map((one) => one.question));
  const asked = new Map<string, Promise<Answer | null>>();
  const wait = () => new Promise((resolve) => setTimeout(resolve, stepMs));

  const find = async (id: string) => {
    const triage = (await allTriages()).find((one) => one.tenderId === id);
    if (!triage) throw new Error(`There is no saved triage of ${id}.`);
    return triage;
  };

  return {
    tenders,
    triages,
    questions,
    runs,
    canTriage: (id) => id === TO_REPLAY,
    company,
    isUpdate,
    updateStart,
    // Changes to the company do not change the saved triage. The app says so.
    async read(id) {
      const [saved, asked] = await Promise.all([find(id), savedQuestions(), wait()]);
      return asked.map((one) => toQuestion(one, saved));
    },
    async judge(id, replies) {
      const [saved, asked] = await Promise.all([find(id), savedQuestions(), wait()]);
      return judgeWith(saved, asked, replies);
    },
    update: (message, turn, now) => Promise.resolve(reply(message, turn, now)),
    ask(question) {
      const key = plain(question);
      let answer = asked.get(key);
      if (!answer) {
        answer = answers().then((all) => all.find((one) => plain(one.question.en) === key || plain(one.question.he) === key) ?? null);
        asked.set(key, answer);
      }
      return answer;
    },
  };
}

/** A part of a file, also as one promise. */
function derived<T, U>(load: () => Promise<T>, change: (value: T) => U): () => Promise<U> {
  let result: Promise<U> | undefined;
  return () => (result ??= load().then(change));
}
