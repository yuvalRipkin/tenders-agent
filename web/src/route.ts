// The address after # says everything about what is on the screen, so a link, a reload and the back button
// all work, on any host and without a server.
import { startTransition, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

export type Language = 'en' | 'he';
const PAGES = ['tenders', 'triage', 'company', 'agent', 'how-it-works'] as const;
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
  const newPage = useEffectEvent(onNewPage);
  useEffect(() => {
    let here = window.location.hash;
    // Null means that no page of the app was here before. The browser keeps the state for a return.
    window.history.replaceState(window.history.state ?? ({ back: false } satisfies Visit), '');
    let visit = window.history.state as Visit;

    const onVisit = () => {
      const { hash: to } = window.location;
      if (to === here) {
        // The link of the page that is open already. The browser put a new entry in place of the old one.
        window.history.replaceState(visit, '');
        newPage();
        return;
      }
      isNew.current = !window.history.state;
      if (isNew.current) window.history.replaceState({ back: true } satisfies Visit, '');
      else {
        // The language may have changed since the person was on this page.
        const { language } = parseRoute(here);
        if (parseRoute(to).language !== language) window.history.replaceState(window.history.state, '', hrefOf({ ...parseRoute(to), language }));
      }
      here = window.location.hash;
      visit = window.history.state as Visit;
      const show = () => startTransition(() => setHash(window.location.hash));
      // Inside this event React draws at once, so that the browser can restore the place on an old page.
      // A new page may still need data. After the event, React keeps the page before it until the data is there.
      if (isNew.current) setTimeout(show);
      else show();
    };
    const onReplace = () => {
      here = window.location.hash;
      setHash(here);
    };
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
    newPage();
  }, [hash]);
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
/** To the page before. `otherwise` is for a page that was opened directly. */
export function goBack(otherwise: Route): void {
  if ((window.history.state as Visit | null)?.back) window.history.back();
  else openRoute(otherwise);
}
