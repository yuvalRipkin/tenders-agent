import { createContext, useContext } from 'react';
import type { Words } from './data/types.ts';
import type { Language } from './route.ts';

export const LanguageContext = createContext<Language>('en');

export function useLanguage() {
  const language = useContext(LanguageContext);
  return {
    language,
    /** Words of the app itself. */
    t: (en: string, he: string) => (language === 'he' ? he : en),
    /** Words that came with the data. */
    pick: (words: Words) => (typeof words === 'string' ? words : words[language]),
    /** 5 Jan 2027, with the time when there is one. */
    date: (when: string) => formatDate(when, language),
  };
}

export function formatDate(when: string, language: Language): string {
  const [day = '', time] = when.split('T');
  const text = new Intl.DateTimeFormat(language === 'he' ? 'he-IL' : 'en-GB', {
    timeZone: 'UTC',
    year: 'numeric',
    month: language === 'he' ? 'numeric' : 'short',
    day: 'numeric',
  }).format(new Date(`${day}T00:00:00Z`));
  return time ? `${text}, ${time}` : text;
}

/** Now in Israel, in the form of `closesAt`. */
export const israelNow = (now = new Date()) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }).format(now).replace(' ', 'T');

/** Below 0 when the day has passed. */
export const daysUntil = (when: string, now: string) =>
  Math.round((Date.parse(when.slice(0, 10)) - Date.parse(now.slice(0, 10))) / 86_400_000);
