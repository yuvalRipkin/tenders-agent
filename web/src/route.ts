// The address after # says everything about what is on the screen, so a link, a reload and the back button
// all work, on any host and without a server.
import { startTransition, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type Language = 'en' | 'he';
const PAGES = ['tenders', 'triage', 'ask', 'how-it-works'] as const;
export type Page = (typeof PAGES)[number];

export interface Route {
  language: Language;
  page: Page;
  /** On the pages `tenders` and `triage`. */
  tenderId?: string | undefined;
  params: Record<string, string>;
}

export function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?');
  const [language, page, tenderId] = path.split('/');
  const known = PAGES.find((one) => one === page) ?? 'tenders';
  return {
    language: language === 'he' ? 'he' : 'en',
    page: known,
    ...(tenderId && (known === 'tenders' || known === 'triage') ? { tenderId } : {}),
    params: Object.fromEntries(new URLSearchParams(query)),
  };
}

export function hrefOf({ language, page, tenderId, params }: Route): string {
  const query = new URLSearchParams(params).toString();
  return `#/${language}/${page}${tenderId ? `/${tenderId}` : ''}${query ? `?${query}` : ''}`;
}

const CHANGED = 'route-changed';

/** The part of the address after #. `onNewPage` runs once a new page is on the screen, and not on a return to an old one. */
export function useHash(onNewPage: () => void): string {
  const [hash, setHash] = useState(() => window.location.hash);
  const isNew = useRef(false);
  useEffect(() => {
    // Null means that no page of the app was here before. The browser keeps the state for a return.
    if (window.history.state === null) window.history.replaceState({ back: false } satisfies Visit, '');
    const onVisit = () => {
      isNew.current = window.history.state === null;
      if (isNew.current) window.history.replaceState({ back: true } satisfies Visit, '');
      const show = () => startTransition(() => setHash(window.location.hash));
      // Inside this event React draws at once, so that the browser can restore the place on an old page.
      // A new page may still need data. After the event, React keeps the page before it until the data is there.
      if (isNew.current) setTimeout(show);
      else show();
    };
    const onReplace = () => setHash(window.location.hash);
    window.addEventListener('popstate', onVisit);
    window.addEventListener(CHANGED, onReplace);
    return () => {
      window.removeEventListener('popstate', onVisit);
      window.removeEventListener(CHANGED, onReplace);
    };
  }, []);
  useLayoutEffect(() => {
    if (!isNew.current) return;
    isNew.current = false;
    onNewPage();
  }, [hash, onNewPage]);
  return hash;
}

/** Changes the address without a new step for the back button, such as for a filter. */
export function replaceRoute(route: Route): void {
  window.history.replaceState(window.history.state, '', hrefOf(route));
  window.dispatchEvent(new Event(CHANGED));
}

export function openRoute(route: Route): void {
  window.location.hash = hrefOf(route);
}

interface Visit {
  /** There is a page of the app to go back to. */
  back: boolean;
}
export const canGoBack = () => (window.history.state as Visit | null)?.back === true;
