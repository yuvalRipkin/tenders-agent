import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { savedSource } from '../src/data/saved.ts';
import { open } from './helpers.tsx';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-26T08:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent);
const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

describe('tenders', () => {
  it('shows what fits the company first, with the best score on top', async () => {
    await open('');
    expect(heading()).toBe('8 tenders fit your company');
    expect(rows()).toHaveLength(8);
    expect(rows()[0]).toMatch(/^Score 98Call for quotes for cyber incident response.*Closes 18 Jan 2027$/);
    expect(rows()[1]).toMatch(/Closes tomorrow$/);
  });

  it('says what was rejected and why, and keeps the choice in the address', async () => {
    await open('#/en/tenders');
    await userEvent.click(screen.getByRole('button', { name: '155 rejected' }));
    expect(rows()).toHaveLength(20);
    await userEvent.click(screen.getByRole('button', { name: 'Show all 155' }));
    expect(rows()).toHaveLength(155);
    expect(rows().at(-1)).toContain('Your profile leaves out titles with');
    expect(window.location.hash).toBe('#/en/tenders?tab=reject&show=all');
  });

  it('filters by type of business, without scores', async () => {
    await open('#/en/tenders?tab=reject');
    await userEvent.selectOptions(screen.getByLabelText('Type of business'), 'Medical supplies');
    expect(heading()).toBe('14 tenders');
    expect(rows()).toHaveLength(14);
    expect(screen.queryByText('Score')).toBeNull();
    expect(screen.getByText(/nobody has checked it yet/)).toBeTruthy();
  });

  it('shows tenders that could not be sorted instead of hiding them', async () => {
    await open('#/en/tenders?type=none');
    expect(rows()).toHaveLength(3);
  });

  it('never says that a tender is open after its deadline', async () => {
    vi.setSystemTime(new Date('2027-01-05T14:00:00Z')); // 16:00 in Israel, the minute that the SMS tender closes
    await open('#/en/tenders');
    expect(rows().find((row) => row?.includes('malicious SMS'))).toMatch(/Closed 5 Jan 2027$/);
    expect(rows().filter((row) => row?.includes('Closed'))).toHaveLength(3);
  });

  it('changes everything with the language, also the selected type', async () => {
    await open('#/en/tenders?type=food');
    await userEvent.click(screen.getByRole('button', { name: 'עברית' }));
    expect(document.documentElement).toMatchObject({ lang: 'he', dir: 'rtl' });
    expect(screen.getByLabelText<HTMLSelectElement>('סוג העסק').selectedOptions[0]?.textContent).toBe('מזון והסעדה');
    expect(document.getElementById('type')?.textContent).not.toMatch(/[a-z]/i);
    expect(window.location.hash).toBe('#/he/tenders?type=food');
  });
});

describe('the back link', () => {
  it('returns to the same list, in the language of now', async () => {
    await open('#/en/tenders?tab=unclear');
    // Three that need a look, and one whose page did not open.
    expect(rows()).toHaveLength(4);
    await userEvent.click(screen.getAllByRole('listitem')[0]!.querySelector('a')!);
    await screen.findByRole('link', { name: 'Back' });
    await userEvent.click(screen.getByRole('button', { name: 'עברית' }));
    await userEvent.click(screen.getByRole('link', { name: 'חזרה' }));
    expect(await screen.findByRole('button', { name: '4 לבדיקה' })).toBeTruthy();
    expect(window.location.hash).toBe('#/he/tenders?tab=unclear');
  });
});

describe('one tender', () => {
  it('shows each condition with its quote, page and what is missing', async () => {
    await open('#/en/triage/4000624935');
    expect(screen.getByText('Does not fit right now: one condition is not met')).toBeTruthy();
    const finding = screen.getByText(/^A turnover of at least/).closest('details');
    expect(finding?.textContent).toContain('2.9 מיליון');
    expect(finding?.textContent).toContain('Tender booklet, p. 5');
    expect(screen.getByText('The demo shows 6 of 83.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Official page' }).getAttribute('href')).toBe('https://mr.gov.il/ilgstorefront/he/p/4000624935');
    await userEvent.click(screen.getByRole('button', { name: '4 dates' }));
    expect(screen.getByText('4 Feb 2027, 14:00')).toBeTruthy();
  });

  it('puts the tender that can be triaged first', async () => {
    await open('#/en/triage');
    const waiting = screen.getByRole('heading', { name: 'Not triaged yet' }).closest('section')!;
    expect(within(waiting).getAllByRole('listitem')[0]?.textContent).toMatch(/^National Institute for Impact-Driven AI.*Ready to run/);
  });

  it('asks about the company before it judges a tender', async () => {
    await open('#/en/triage/4000626416');
    await press('Run triage');
    expect(await screen.findByRole('heading', { name: 'Your company' })).toBeTruthy();
    await press('Save and run triage');
    await press('Answer 6 questions');
    expect((await screen.findByText('Question 1 of 6')).nextSibling?.textContent).toBe('Can your company commit at least ₪16 million a year?');
    expect(screen.getByText('Tender booklet, p. 29')).toBeTruthy();
    await press('No');
    await press('I don’t know');
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(screen.getByText('Question 2 of 6')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'I don’t know' }).getAttribute('aria-pressed')).toBe('true');
    // Leaving the questions keeps the answers.
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await press('Answer 6 questions');
    expect((await screen.findByRole('button', { name: 'No' })).getAttribute('aria-pressed')).toBe('true');
    await press('Skip the rest and judge now');

    expect(await screen.findByText('Does not fit right now: one condition is not met')).toBeTruthy();
    expect(window.location.hash).toBe('#/en/triage/4000626416');
    const finding = screen.getByText(/^The offer must commit/).closest('details');
    expect(finding?.textContent).toContain('Checked against your answer: No. No document was checked.');
    expect(screen.getByRole('button', { name: '12 conditions' })).toBeTruthy();

    // The facts were checked, so a change of the answers leads straight to the questions.
    await userEvent.click(screen.getByRole('link', { name: 'Change your answers' }));
    await screen.findByText('Question 1 of 6');
    await press('Yes');
    await press('Skip the rest and judge now');
    expect(await screen.findByText('Check the conditions and papers before you decide')).toBeTruthy();
    await userEvent.click(screen.getByRole('link', { name: 'Triage' }));
    const done = (await screen.findByRole('heading', { name: 'Triaged' })).closest('section')!;
    expect(within(done).getAllByRole('listitem')).toHaveLength(3);
  });

  it('does not start again when the company form is saved from the history', async () => {
    const source = savedSource(0);
    const read = vi.spyOn(source, 'read');
    await open('#/en/company?for=4000626416', source);
    await press('Save and run triage');
    await screen.findByRole('button', { name: 'Answer 6 questions' });
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    await press('Save');
    expect(await screen.findByRole('button', { name: 'Answer 6 questions' })).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shows a tender without a triage also when the company does not load', async () => {
    const failed = Promise.reject<never>(new Error('no connection'));
    failed.catch(() => undefined);
    await open('#/en/tenders/4000626437', { ...savedSource(0), company: () => failed });
    expect(screen.getByRole('link', { name: 'Official page' })).toBeTruthy();
  });

  it('shows the tender when the questions of the address are gone', async () => {
    await open('#/en/triage/4000626416?question=3');
    expect(screen.getByRole('button', { name: 'Run triage' })).toBeTruthy();
  });

  it('gives the button back when a triage fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const source = { ...savedSource(0), read: () => Promise.reject(new Error('no connection')) };
    await open('#/en/triage/4000626416', source);
    await press('Run triage');
    await press('Save and run triage');
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Run triage' });
    expect(button.disabled).toBe(false);
    vi.restoreAllMocks();
  });

  it('offers no triage that the demo does not have', async () => {
    await open('#/en/tenders/4000626437');
    expect(screen.getByText('The demo has no saved triage of this tender.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run triage' })).toBeNull();
  });

  it('says so when the number is unknown', async () => {
    await open('#/en/tenders/123');
    expect(heading()).toBe('This tender is not in the saved data');
  });
});

describe('the company', () => {
  it('keeps what was changed, added and removed after saving, and drops it on the way back', async () => {
    await open('#/en/triage');
    const edit = async () => userEvent.click(await screen.findByRole('link', { name: /^Facts/ }));
    await edit();
    await userEvent.type(await screen.findByLabelText('Names'), ', ISO 27001');
    await press('Remove Example company');
    await press('Add a role');
    await userEvent.type(screen.getAllByLabelText('Role').at(-1)!, 'Designer');
    await press('Save');
    await edit();
    expect((await screen.findByLabelText<HTMLInputElement>('Names')).value).toBe('ISO 9001, ISO 27001');
    expect(screen.getAllByLabelText('Customer')).toHaveLength(1);
    await press('עברית');
    expect(screen.getAllByLabelText<HTMLInputElement>('תפקיד').map(({ value }) => value)).toEqual(['מפתחי תוכנה', 'מנהלת פרויקטים', 'מומחה אבטחת מידע', 'Designer']);

    await userEvent.type(screen.getByLabelText('שנה'), '9');
    await userEvent.click(screen.getByRole('link', { name: 'חזרה' }));
    await userEvent.click(await screen.findByRole('link', { name: /^העובדות/ }));
    expect((await screen.findByLabelText<HTMLInputElement>('שנה')).value).toBe('2018');
  });

  it('is updated by writing to the agent, and the update can be undone', async () => {
    await open('#/en/agent');
    await userEvent.type(screen.getByRole('textbox'), 'please update my company{Enter}');
    expect(await screen.findByText(/^What has changed/)).toBeTruthy();
    await press('Send');
    expect(await screen.findByText('Added ISO 27001')).toBeTruthy();
    await press('Send');
    expect(await screen.findByText('Your company details are up to date.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    const certificates = async () => {
      await userEvent.click(screen.getByRole('link', { name: 'See your company details' }));
      const { value } = await screen.findByLabelText<HTMLInputElement>('Names');
      return value;
    };
    expect(await certificates()).toBe('ISO 9001, ISO 27001');
    expect(screen.getAllByLabelText<HTMLInputElement>('Years').at(-1)?.value).toBe('2025 to 2026');
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    await press('Undo');
    expect(await certificates()).toBe('ISO 9001');
  });

  it('is not changed by a message that the demo does not understand', async () => {
    await open('#/en/agent?talk=company');
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'We moved');
    await press('Send');
    expect(await screen.findByText('The demo understands only its example text.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});

describe('ask', () => {
  it('answers a saved question with its quote and source', async () => {
    await open('#/en/agent');
    await userEvent.click(screen.getByRole('link', { name: /yearly turnover/ }));
    expect(await screen.findByText(/^At least ₪2.9 million/)).toBeTruthy();
    expect(screen.getByText(/2.9 מיליון ₪/)).toBeTruthy();
    expect(screen.getByText(/Tender booklet, p. 5/)).toBeTruthy();
  });

  it('answers a typed question whatever its capitals and punctuation', async () => {
    await open('#/en/agent');
    await userEvent.type(screen.getByRole('textbox'), 'which cyber tenders did the agent find{Enter}');
    expect(await screen.findByText(/^Three of the tenders are about cyber/)).toBeTruthy();
  });

  it('says that it has no answer instead of making one up', async () => {
    await open('#/en/agent');
    await userEvent.type(screen.getByRole('textbox'), 'Who won?{Enter}');
    expect(await screen.findByRole('heading', { name: 'Who won?' })).toBeTruthy();
    expect(screen.getByText('The demo has saved answers to the questions below only.')).toBeTruthy();
  });
});

describe('when data does not load', () => {
  it('asks once, and does not try again without end', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.resetModules();
    const load = vi.fn(() => {
      throw new Error('no connection');
    });
    vi.doMock('../src/data/saved/runs.json', load);
    const fresh = await import('../src/data/saved.ts');
    await open('#/en/how-it-works', fresh.savedSource(0));
    expect(await screen.findByRole('heading', { name: 'This page did not load' })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
    vi.doUnmock('../src/data/saved/runs.json');
    vi.restoreAllMocks();
  });

  it('says so, and another page still works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = Promise.reject<never>(new Error('no connection'));
    failed.catch(() => undefined);
    await open('#/en/how-it-works', { ...savedSource(0), runs: () => failed });
    expect(heading()).toBe('This page did not load');
    await userEvent.click(screen.getByRole('link', { name: 'Tenders' }));
    expect(await screen.findByText('8 tenders fit your company')).toBeTruthy();
    vi.restoreAllMocks();
  });
});
