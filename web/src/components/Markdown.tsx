import type { ReactNode } from 'react';
import type { Tender } from '../data/types.ts';
import { TenderRow } from './TenderRow.tsx';
import { useReason } from './use-reason.ts';

/** Only to the official site, so an answer can never send a person anywhere else. */
const LINK = /(?<!\\)\[((?:\\.|[^\]\\])*)\]\((https:\/\/mr\.gov\.il\/[^\s)]*)\)/;
/** Marks for code and bold text, which the model writes sometimes. The agent escapes them, so they would show as they are. */
const MARKS = /(?:\\`){3}(?:\w+(?=\s))?|\\`|\\\*\\\*/g;
const unescape = (text: string) => text.replace(MARKS, '').replace(/\\([\\`*_[\]<>])/g, '$1');

/** Words with links. Everything else stays text, so nothing in an answer can become a part of the page. */
function inline(text: string): ReactNode[] {
  const [before = '', name, address, ...rest] = text.split(LINK);
  if (address === undefined) return [unescape(text)];
  return [
    unescape(before),
    <a key={address} className="official" href={address} target="_blank" rel="noopener noreferrer">{unescape(name!)}</a>,
    ...inline(rest.join('')),
  ];
}

/**
 * The Markdown that the agent writes: headings, lists and links. A block about a tender that the app knows
 * is shown as the row that the tender has everywhere else.
 */
export function Markdown({ text, tenders }: { text: string; tenders: Tender[] }) {
  const reasonOf = useReason();
  const parts: ({ rows: Tender[] } | { lines: string[] })[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const number = /^### /.test(block) ? /^- \[[^\]]*\]\(https:\/\/mr\.gov\.il\/ilgstorefront\/he\/p\/(\d+)\)$/m.exec(block)?.[1] : undefined;
    const tender = tenders.find(({ id }) => id === number);
    const last = parts.at(-1);
    if (tender && last && 'rows' in last) last.rows.push(tender);
    else parts.push(tender ? { rows: [tender] } : { lines: block.split('\n').filter((line) => line.trim()) });
  }
  return parts.map((part, index) => ('rows' in part
    ? <ul key={index} className="rows">{part.rows.map((tender) => <TenderRow key={tender.id} tender={tender} text={reasonOf(tender)} score />)}</ul>
    : <Lines key={index} lines={part.lines} />));
}

function Lines({ lines }: { lines: string[] }) {
  const parts: ReactNode[] = [];
  let items: string[] = [];
  const endList = () => {
    if (items.length > 0) parts.push(<ul key={parts.length}>{items.map((item, index) => <li key={index} dir="auto">{inline(item)}</li>)}</ul>);
    items = [];
  };
  for (const line of lines) {
    if (line.startsWith('- ')) {
      items.push(line.slice(2));
      continue;
    }
    endList();
    const heading = /^#{2,3} (.*)$/.exec(line)?.[1];
    parts.push(heading === undefined
      ? <p key={parts.length} dir="auto">{inline(line)}</p>
      : <h3 key={parts.length} dir="auto">{inline(heading)}</h3>);
  }
  endList();
  return parts;
}
