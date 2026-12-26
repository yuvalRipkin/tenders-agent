// The questions of the demo, and what the answers do to a saved triage. Simple rules, and no model.
import type { Finding, Findings, Question, Replies, Text, Triage } from './types.ts';

/** This triage is done too, but the demo shows it only after a press on the button, or when the agent is asked for it. */
export const TO_REPLAY = '4000626416';

type Group = keyof Triage['conditions'];

export interface SavedQuestion {
  id: string;
  text: Text;
  /** Which of the unknown conditions it answers, counted from 0. */
  conditions: number[];
  /** The answer that meets them. */
  meets: 'yes' | 'no';
  /** Where the other answer puts them. */
  otherwise: 'notMet' | 'unknown';
}

export function toQuestion({ id, text, conditions }: SavedQuestion, saved: Triage): Question {
  const findings = conditions.map((index) => saved.conditions.unknown.items[index]!);
  return { id, text, quotes: findings.map(({ quote }) => quote), source: findings[0]!.source };
}

export function judgeWith(saved: Triage, questions: SavedQuestion[], replies: Replies): Triage {
  const groups: Record<Group, Finding[]> = { notMet: [...saved.conditions.notMet.items], unknown: [], met: [...saved.conditions.met.items] };
  saved.conditions.unknown.items.forEach((finding, index) => {
    const question = questions.find(({ conditions }) => conditions.includes(index));
    const [group, judged] = question ? answered(finding, question, replies) : (['unknown', finding] as const);
    groups[group].push(judged);
  });
  const all = (items: Finding[]): Findings => ({ total: items.length, items });
  const conditions = { notMet: all(groups.notMet), unknown: all(groups.unknown), met: all(groups.met) };
  return { ...saved, conditions, verdict: verdictOf(conditions.notMet.total) ?? saved.verdict };
}

function answered(finding: Finding, { id, meets, otherwise }: SavedQuestion, replies: Replies): [Group, Finding] {
  const reply = replies[id];
  if (!reply) return ['unknown', { ...finding, basis: { en: 'You skipped this question.', he: 'דילגת על השאלה הזו.' } }];
  if (reply === 'unknown') return ['unknown', { ...finding, basis: { en: 'You answered: I don’t know.', he: 'ענית: לא ידוע לי.' } }];
  const said = reply === 'yes' ? { en: 'Yes', he: 'כן' } : { en: 'No', he: 'לא' };
  const group = reply === meets ? 'met' : otherwise;
  const { text, quote, source, missing } = finding;
  return [group, {
    // Without `why`: the reason it was unknown is not true any more.
    text, quote, source,
    ...(group === 'unknown' && missing ? { missing } : {}),
    basis: {
      en: `Checked against your answer: ${said.en}. No document was checked.`,
      he: `נבדק מול התשובה שלך: ${said.he}. לא נבדק מסמך.`,
    },
  }];
}

function verdictOf(notMet: number): Text | null {
  if (notMet === 0) return null;
  if (notMet === 1) return { en: 'Does not fit right now: one condition is not met', he: 'לא מתאים כרגע: תנאי סף אחד לא מתקיים' };
  return { en: `Does not fit right now: ${notMet} conditions are not met`, he: `לא מתאים כרגע: ${notMet} תנאי סף לא מתקיימים` };
}
