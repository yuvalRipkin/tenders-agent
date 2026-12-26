import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { connectChat, toCompany, toFacts } from '../src/data/chat.ts';
import { TO_REPLAY } from '../src/data/saved-questions.ts';
import { savedSource } from '../src/data/saved.ts';
import type { ChatReply, Company } from '../src/data/types.ts';
import { open } from './helpers.tsx';

const example = await savedSource(0).company();
const CYBER = '4000624393';
/** Not from the page of a tender, and no triage was done here. */
const NOWHERE = { openTender: null, replies: null };
const answer = (reply: Partial<Extract<ChatReply, { text: string }>>): ChatReply => ({ text: 'ok', asksYes: false, shown: [], starts: null, company: example, ...reply });

/** The app with an agent that gives these answers. */
async function talk(hash: string, ...replies: (ChatReply | Error)[]) {
  const said = vi.fn<(message: string, company: Company) => Promise<ChatReply>>(() => {
    const reply = replies.shift();
    return reply instanceof Error || !reply ? Promise.reject(reply ?? new Error('Nothing more to say')) : Promise.resolve(reply);
  });
  await open(hash, { ...savedSource(0), chat: { provider: 'OpenAI', say: said } });
  return said;
}
const write = async (text: string) => userEvent.type(await screen.findByRole('textbox', { name: 'Write to the agent' }), text);

describe('the conversation', () => {
  it('answers any question, and goes on from there', async () => {
    const said = await talk('#/en/agent', answer({ text: 'Do you mean *all*?' }), answer({ text: 'Fine.' }));
    await write('What is new?{Enter}');
    expect(await screen.findByText('Do you mean *all*?')).toBeTruthy();
    await write('Yes, all{Enter}');
    expect(await screen.findByText('Fine.')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent)).toEqual(['Your message: What is new?', 'Your message: Yes, all']);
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

  it('shows no marks of Markdown, and links only to the official site', async () => {
    const fence = '\\`\\`\\`';
    await talk('#/en/agent', answer({ text: `${fence}python print("hi") ${fence}\n\n\\*\\*Note\\*\\* \\<img src=x onerror=alert(1)\\> [x](https://bad.example/)` }));
    await write('Code?{Enter}');
    expect(await screen.findByText('print("hi")')).toBeTruthy();
    expect(screen.getByText('Note <img src=x onerror=alert(1)> [x](https://bad.example/)')).toBeTruthy();
    expect(document.querySelector('.turns img, .turns a')).toBeNull();
  });

  it('changes the company only after a yes, and the form shows it', async () => {
    const changed = { ...example, certificates: 'ISO 9001, ISO 27001' };
    const said = await talk('#/en/agent', answer({ asksYes: true }), answer({ company: changed }), answer({ company: changed }));
    await write('We got ISO 27001{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, save' }));
    await waitFor(() => expect(said).toHaveBeenLastCalledWith('Yes', example, 'en', NOWHERE));
    expect(screen.queryByRole('button', { name: 'Yes, save' })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: 'Triage' }));
    await userEvent.click(await screen.findByRole('link', { name: /^Facts|^The facts/ }));
    expect((await screen.findByLabelText<HTMLInputElement>('Names')).value).toBe('ISO 9001, ISO 27001');
    await userEvent.click(screen.getByRole('link', { name: 'Agent' }));
    await write('And now?{Enter}');
    await waitFor(() => expect(said).toHaveBeenLastCalledWith('And now?', changed, 'en', NOWHERE));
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
    expect(within(document.querySelector('.talk')!).getByText(/^Your messages and the company details go to a model of OpenAI/)).toBeTruthy();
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

describe('what a person types in the form', () => {
  it.each([['2024', 2024, 2024], ['March 2024', 2024, 2024], ['until 2023', 2023, 2023], ['2022 to today', 2022, null], ['מ-2022', 2022, null], ['2021-2023', 2021, 2023]])('%s', (years, fromYear, toYear) => {
    const { projects } = toFacts({ ...example, projects: [{ ...example.projects[0]!, years }] }, 'en');
    expect(projects[0]).toMatchObject({ fromYear, toYear });
  });

  it('is never read as another number', () => {
    const { foundedYear, turnover } = toFacts({ ...example, founded: 'c. 2018', turnover: ['3.600.000', '2 million', '1,200'].map((nis, index) => ({ year: 2020 + index, nis })) }, 'en');
    expect(foundedYear).toBeNull();
    expect(turnover).toEqual([{ year: 2022, nis: 1200 }]);
  });

  it('runs a triage inside the conversation, and then the agent knows the answers', async () => {
    const said = await talk('#/en/agent', answer({ shown: [TO_REPLAY], starts: TO_REPLAY }), answer({ shown: [TO_REPLAY] }));
    await write('Run a triage on the AI institute{Enter}');
    const bubble = within(document.querySelector('.talk')!);
    expect(await bubble.findByText('Question 1 of 6')).toBeTruthy();
    // Nothing else is offered while the agent waits for an answer.
    expect(document.querySelector('.next')).toBeNull();
    await userEvent.click(bubble.getByRole('button', { name: 'No' }));
    expect(await bubble.findByText('Question 2 of 6')).toBeTruthy();
    await userEvent.click(bubble.getByRole('button', { name: 'Skip the rest and judge now' }));
    expect(await bubble.findByText('Does not fit right now: one condition is not met')).toBeTruthy();
    expect(bubble.getByRole('link', { name: /^Open the whole triage/ }).getAttribute('href')).toBe(`#/en/triage/${TO_REPLAY}`);
    await userEvent.click(bubble.getByRole('button', { name: 'Can we bid on it?' }));
    await waitFor(() => expect(said).toHaveBeenLastCalledWith('Can we bid on it?', example, 'en', { openTender: null, replies: { commitment: 'no' } }));
  });

  it('opens from the page of a tender, and knows which one', async () => {
    const said = await talk(`#/en/tenders/${CYBER}`, answer({ shown: [CYBER] }), answer({}));
    await userEvent.click(await screen.findByRole('link', { name: 'Ask the agent' }));
    expect(await screen.findByText(/^About: /)).toBeTruthy();
    await write('Is it for us?{Enter}');
    await waitFor(() => expect(said).toHaveBeenLastCalledWith('Is it for us?', example, 'en', { openTender: CYBER, replies: null }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.queryByText(/^About: /)).toBeNull();
    await write('And in general?{Enter}');
    await waitFor(() => expect(said).toHaveBeenLastCalledWith('And in general?', example, 'en', NOWHERE));
  });

  it('shows a comparison as a table, with links to the tenders in the app', async () => {
    const text = `Take the first.\n\n|   | [One](https://mr.gov.il/ilgstorefront/he/p/${CYBER}) | Two \\<b\\> |\n| --- | --- | --- |\n| Fit | 98 | 95 |`;
    await talk('#/en/agent', answer({ text, shown: [CYBER, TO_REPLAY] }));
    await write('Compare{Enter}');
    const table = within(await screen.findByRole('table'));
    expect(table.getByRole('link', { name: 'One' }).getAttribute('href')).toBe(`#/en/tenders/${CYBER}`);
    expect(table.getByRole('columnheader', { name: 'Two <b>' })).toBeTruthy();
    expect(table.getAllByRole('cell').map((one) => one.textContent)).toEqual(['', '98', '95']);
    expect(within(document.querySelector('.next')!).getAllByRole('button').map((one) => one.textContent)).toEqual(['Compare the first two', 'Can we bid on the first one?', 'Which one is best for us, and why?']);
  });
});

describe('the connection', () => {
  const facts = toFacts(example, 'en');
  /** A server that answers with these bodies, and what it was asked. */
  function server(...bodies: object[]) {
    const asked: { visitor: string | null; company: unknown; companyChanged: boolean }[] = [];
    const say = connectChat(() => Promise.resolve(example), (_, request) => {
      asked.push(JSON.parse(request!.body as string) as (typeof asked)[number]);
      return Promise.resolve(Response.json(bodies.shift()));
    });
    return { say, asked };
  }
  const hi = { visitor: 'v1', text: 'Hi', asksYes: false, shown: [], starts: null, company: facts };

  it('goes on with the same conversation, and starts a new one when that ended', async () => {
    const { say, asked } = server(hi, { refused: 'ended' }, hi);
    expect(await say('a', example, 'en', NOWHERE)).toEqual({ text: 'Hi', asksYes: false, shown: [], starts: null, company: example });
    expect(await say('b', example, 'he', NOWHERE)).toEqual({ refused: 'ended' });
    await say('b', example, 'he', NOWHERE);
    expect(asked.map(({ visitor }) => visitor)).toEqual([null, 'v1', null]);
  });

  it('sends the facts of the agent back as they came, until the form is saved', async () => {
    const told = { ...facts, certificates: ['ISO 27001, cloud services'] };
    const { say, asked } = server({ ...hi, company: told }, hi, hi);
    const reply = await say('a', example, 'en', NOWHERE);
    if ('refused' in reply) throw new Error(reply.refused);
    await say('b', reply.company, 'en', NOWHERE);
    await say('c', { ...example, founded: '2015' }, 'en', NOWHERE);
    expect(asked[1]).toMatchObject({ company: told, companyChanged: false });
    expect(asked[2]).toMatchObject({ company: { foundedYear: 2015 }, companyChanged: true });
  });

  it('knows a limit from an error', async () => {
    expect(await server({ refused: 'busy' }).say('a', example, 'en', NOWHERE)).toEqual({ refused: 'busy' });
    await expect(server({ refused: 'failed' }).say('a', example, 'en', NOWHERE)).rejects.toThrow('failed');
  });
});
