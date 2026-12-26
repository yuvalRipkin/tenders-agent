// Free checks of the quality eval cases in `eval-cases/`: every file can be read, and the set keeps its rules.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AREAS, type Area, listCases, loadArea } from '../../src/eval/cases.ts';
import { hasTerms } from '../../src/eval/words.ts';

const areas = Object.keys(AREAS) as Area[];

describe.each(areas)('the cases of %s', (area) => {
  const cases = listCases(area);

  it('has enough cases, each with an id of its own', () => {
    // A journey is a whole conversation, and each of its messages is a case.
    expect(cases.length).toBeGreaterThanOrEqual(area === 'journeys' ? 20 : 30);
    const ids = cases.map(({ id }) => id);
    expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
  });

  it('never hides a case whose answer nobody confirmed', () => {
    expect(cases.filter(({ truth, split }) => truth === 'unchecked' && split === 'hidden')).toEqual([]);
  });
});

describe('the question cases', () => {
  const questions = loadArea('questions').flatMap(({ content }) => content);

  it('have the expected answer inside the words copied from the document', () => {
    const outside = questions.filter(({ expect: wanted }) => wanted.answer !== null && !hasTerms(wanted.anchor.quote, wanted.answer));
    expect(outside.map(({ id }) => id)).toEqual([]);
  });

  it('have enough questions that the documents do not answer', () => {
    expect(questions.filter(({ expect: wanted }) => wanted.answer === null).length).toBeGreaterThanOrEqual(15);
  });
});

describe('cases that must agree with another case', () => {
  const agree = (cases: readonly { id: string; expect: string; sameAs?: string | undefined }[]) => {
    const expected = new Map(cases.map((c) => [c.id, c.expect]));
    return cases.filter((c) => c.sameAs !== undefined && expected.get(c.sameAs) !== c.expect).map(({ id }) => id);
  };

  it('name a case that exists and expect the same', () => {
    expect(agree(loadArea('first-look').flatMap(({ content }) => content))).toEqual([]);
    expect(agree(loadArea('closer-look').flatMap(({ content }) => content))).toEqual([]);
  });
});

describe('the conversation cases', () => {
  it('name only tenders of the lists that the person saw, when they point by place', () => {
    for (const { content } of loadArea('conversation')) {
      for (const c of content) {
        const seen = new Set<string>([...c.lastReport, ...c.earlier.flatMap(({ shown }) => shown)]);
        const numbersInMessage: string[] = c.message.match(/\d{6,}/g) ?? [];
        const named = [...(c.expect.tenderNumbers ?? []), ...(c.expect.opinions ?? []).flatMap(({ tender }) => tender ?? [])];
        expect(named.filter((n) => !seen.has(n) && !numbersInMessage.includes(n)), c.id).toEqual([]);
      }
    }
  });
});

describe.each(['eval-cases', 'eval-results'])('the files of %s', (folder) => {
  it('hold no email address, because the repository is public and documents name contact people', () => {
    const files = existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((name) => /\.jsonl?$/.test(name)) : [];
    expect(files.filter((name) => /[\w.-]+@[\w-]+\.[\w.-]+/.test(readFileSync(`${folder}/${name}`, 'utf8')))).toEqual([]);
  });
});
