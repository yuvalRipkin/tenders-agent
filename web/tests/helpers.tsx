import { act, cleanup, render } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { savedSource } from '../src/data/saved.ts';
import type { TenderSource } from '../src/data/source.ts';

window.scrollTo = vi.fn();
window.matchMedia = vi.fn(() => ({ matches: false }) as MediaQueryList);
Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

/** Opens the app at an address, like a person who follows a link. */
export async function open(hash: string, source: TenderSource = savedSource(0)) {
  window.history.replaceState(null, '', hash);
  await act(async () => {
    render(<App source={source} />);
    // The saved files are loaded when they are first needed.
    await Promise.all([source.tenders(), source.triages(), source.questions(), source.runs(), source.company()].map((one) => one.catch(() => undefined)));
  });
}
