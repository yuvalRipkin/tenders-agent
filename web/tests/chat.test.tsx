import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { connectChat, toCompany, toFacts } from '../src/data/chat.ts';
import { savedSource } from '../src/data/saved.ts';
import type { ChatReply, Company } from '../src/data/types.ts';
import { open } from './helpers.tsx';

const example = await savedSource(0).company();
const CYBER = '4000624393';
const answer = (reply: Partial<Extract<ChatReply, { text: string }>>): ChatReply => ({ text: 'ok', asksYes: false, ...reply });

/** The app with an agent that gives these answers. */
async function talk(hash: string, ...replies: (ChatReply | Error)[]) {
  const said = vi.fn<(message: string, company: Company) => Promise<ChatReply>>(() => {
    const reply = replies.shift();
    return reply instanceof Error || !reply ? Promise.reject(reply ?? new Error('Nothing more to say')) : Promise.resolve(reply);
  });
  await open(hash, { ...savedSource(0), say: said });
  return said;
}
const write = (text: string) => userEvent.type(screen.getByRole('textbox', { name: 'Write to the agent' }), text);

describe('the conversation', () => {
  it('answers any question, and goes on from there', async () => {
    const said = await talk('#/en/agent', answer({ text: 'Do you mean *all*?' }), answer({ text: 'Fine.' }));
    await write('What is new?{Enter}');
    expect(await screen.findByText('Do you mean *all*?')).toBeTruthy();
    await write('Yes, all{Enter}');
    expect(await screen.findByText('Fine.')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent)).toEqual(['What is new?', 'Yes, all']);
    expect(said.mock.calls.map(([message]) => message)).toEqual(['What is new?', 'Yes, all']);
  });

  it('shows a tender as its row, and other text as it was written', async () => {
    const text = `I found one \\[here\\].\n\n### 1. כותרת\n- Deadline: x\n- [Official page](https://mr.gov.il/ilgstorefront/he/p/${CYBER})\n\n### 2. Unknown <b>tender</b>\n- [Official page](https://mr.gov.il/ilgstorefront/he/p/1)\n- [Bad](javascript:alert)`;
    await talk('#/en/agent', answer({ text }));
    await userEvent.click(screen.getByRole('button', { name: 'Which cyber tenders are open?' }));
    expect(await screen.findByText('I found one [here].')).toBeTruthy();
    const row = document.querySelector(`a[href="#/en/tenders/${CYBER}"]`);
    expect(row).toBeTruthy();
    expect(screen.queryByText('1. כותרת')).toBeNull();
    expect(screen.getByRole('heading', { name: '2. Unknown <b>tender</b>' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Official page' }).map((one) => one.getAttribute('href'))).toEqual(['https://mr.gov.il/ilgstorefront/he/p/1']);
    expect(screen.getByText('[Bad](javascript:alert)')).toBeTruthy();
  });

  it('changes the company only after a yes, and the form shows it', async () => {
    const said = await talk('#/en/agent', answer({ asksYes: true }), answer({ company: { ...example, certificates: 'ISO 9001, ISO 27001' } }), answer({}));
    await write('We got ISO 27001{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, save' }));
    await waitFor(() => expect(said).toHaveBeenLastCalledWith('Yes', example, 'en'));
    expect(screen.queryByRole('button', { name: 'Yes, save' })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: 'Triage' }));
    await userEvent.click(await screen.findByRole('link', { name: /^Facts|^The facts/ }));
    expect((await screen.findByLabelText<HTMLInputElement>('Names')).value).toBe('ISO 9001, ISO 27001');
    await userEvent.click(screen.getByRole('link', { name: 'Agent' }));
    await write('And now?{Enter}');
    expect(said.mock.lastCall?.[1].certificates).toBe('ISO 9001, ISO 27001');
  });

  it('keeps a message that got no answer, and can send it again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const said = await talk('#/en/agent', new Error('offline'), answer({ text: 'Here I am.' }));
    await write('Hello?{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Send again' }));
    expect(await screen.findByText('Here I am.')).toBeTruthy();
    expect(said).toHaveBeenCalledTimes(2);
  });

  it('says so when the messages of the day are over', async () => {
    await talk('#/en/agent', { refused: 'too_many_messages' });
    await write('Hello?{Enter}');
    expect(await screen.findByText(/^That was the last message for today/)).toBeTruthy();
  });

  it('says where the messages go, and does not say that nothing runs a model', async () => {
    await talk('#/en/agent');
    expect(within(document.querySelector('.talk')!).getByText(/go to a model of OpenAI/)).toBeTruthy();
    expect(screen.queryByText(/Nothing here runs a model/)).toBeNull();
  });
});

describe('the company facts', () => {
  it('come back the same from the agent, in both languages', () => {
    expect(toCompany(toFacts(example, 'en'), example)).toEqual(example);
    expect(toCompany(toFacts(example, 'he'), example)).toEqual(example);
    const typed: Company = {
      ...example,
      founded: '',
      turnover: example.turnover.with(0, { year: 2023, nis: '' }),
      projects: [{ customer: 'מכללה', customerType: 'חברה פרטית', what: 'אתר', years: '2024', nis: '' }],
      approvals: { registered: 'no', books: 'unknown', clearance: 'yes' },
      other: ['We speak French'],
    };
    const back = toCompany(toFacts(typed, 'he'), example);
    expect(back).toEqual({ ...typed, projects: [{ ...typed.projects[0], customerType: example.projects[1]!.customerType }] });
  });

  it('are the ones that the agent understands', () => {
    expect(toFacts(example, 'he')).toMatchObject({
      foundedYear: 2018,
      certificates: ['ISO 9001'],
      projects: [{ customer: 'עיריית הדוגמה', fromYear: 2024, toYear: 2025, nis: 650_000 }, { fromYear: 2022, toYear: null }],
      other: ['רשומה בישראל', 'יש אישור ניהול פנקסים בתוקף', 'אין סיווג ביטחוני'],
    });
  });
});

describe('the connection', () => {
  const reply = (body: object, status = 200) => Response.json(body, { status });

  it('goes on with the same conversation', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(reply({ visitor: 'v1', text: 'Hi', asksYes: false, shown: [] })));
    const say = connectChat(() => Promise.resolve(example), send);
    expect(await say('a', example, 'en')).toEqual({ text: 'Hi', asksYes: false });
    await say('b', example, 'he');
    expect(send.mock.calls.map(([, request]) => (JSON.parse(request!.body as string) as { visitor: string }).visitor)).toEqual([null, 'v1']);
  });

  it('knows a limit from an error', async () => {
    const say = (body: object, status: number) => connectChat(() => Promise.resolve(example), () => Promise.resolve(reply(body, status)))('a', example, 'en');
    expect(await say({ refused: 'busy' }, 503)).toEqual({ refused: 'busy' });
    await expect(say({ refused: 'failed' }, 500)).rejects.toThrow('failed');
  });
});
