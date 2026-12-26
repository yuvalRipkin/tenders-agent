import type { ReactNode } from 'react';
import type { Tender } from '../data/types.ts';
import { useLanguage } from '../language.ts';
import { hrefOf, type Language } from '../route.ts';
import { TenderRow } from './TenderRow.tsx';
import { useReason } from './use-reason.ts';

/** Only to the official site, so an answer can never send a person anywhere else. */
const LINK = /(?<!\\)\[((?:\\.|[^\]\\])*)\]\((https:\/\/mr\.gov\.il\/[^\s)]*)\)/;
/** Marks for code and bold text, which the model writes sometimes. The agent escapes them, so they would show as they are. */
const MARKS = /(?:\\`){3}(?:\w+(?=\s))?|\\`|\\\*\\\*/g;
const unescape = (text: string) => text.replace(MARKS, '').replace(/\\([\\`*_[\]<>])/g, '$1');

/** The page of a tender in the app, when the app knows it. */
type PageOf = (address: string) => string | undefined;
const idIn = (address: string) => /^https:\/\/mr\.gov\.il\/ilgstorefront\/he\/p\/(\d+)$/.exec(address)?.[1];
const pagesOf = (tenders: Tender[], language: Language): PageOf => (address) => {
  const tender = tenders.find(({ id }) => id === idIn(address));
  return tender && hrefOf({ language, page: 'tenders', tenderId: tender.id, params: {} });
};

/** Words with links. Everything else stays text, so nothing in an answer can become a part of the page. */
function inline(text: string, pageOf: PageOf): ReactNode[] {
  const [before = '', name, address, ...rest] = text.split(LINK);
  if (address === undefined) return [unescape(text)];
  const page = pageOf(address);
  return [
    unescape(before),
    page
      ? <a key={address} className="link" href={page}>{unescape(name!)}</a>
      : <a key={address} className="official" href={address} target="_blank" rel="noopener noreferrer">{unescape(name!)}</a>,
    ...inline(rest.join(''), pageOf),
  ];
}

/**
 * The Markdown that the agent writes: headings, lists, tables and links. A block about a tender that the app knows
 * is shown as the row that the tender has everywhere else.
 */
export function Markdown({ text, tenders }: { text: string; tenders: Tender[] }) {
  const reasonOf = useReason();
  const { language, pick } = useLanguage();
  const pageOf = pagesOf(tenders, language);
  const parts: ({ rows: Tender[] } | { lines: string[] })[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const number = /^### /.test(block) ? /^- \[[^\]]*\]\(https:\/\/mr\.gov\.il\/ilgstorefront\/he\/p\/(\d+)\)$/m.exec(block)?.[1] : undefined;
    const tender = tenders.find(({ id }) => id === number);
    const last = parts.at(-1);
    if (tender && last && 'rows' in last) last.rows.push(tender);
    else parts.push(tender ? { rows: [tender] } : { lines: block.split('\n').filter((line) => line.trim()) });
  }
  return parts.map((part, index) => ('rows' in part
    ? <ul key={index} className="rows">{part.rows.map((tender) => <TenderRow key={tender.id} tender={tender} text={tender.judgment.verdict === 'reject' ? pick(tender.publisher) : reasonOf(tender)} score={tender.judgment.verdict !== 'reject'} />)}</ul>
    : part.lines[0]?.startsWith('| ') ? <Table key={index} lines={part.lines} pageOf={pageOf} /> : <Lines key={index} lines={part.lines} pageOf={pageOf} />));
}

/** The first line has the names of the columns, and the second only marks. */
function Table({ lines, pageOf }: { lines: string[]; pageOf: PageOf }) {
  const [names = [], , ...rows] = lines.map((line) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
  return (
    <div className="table">
      <table>
        <thead><tr>{names.map((name, index) => (name ? <th key={index} scope="col"><bdi>{inline(name, pageOf)}</bdi></th> : <td key={index} />))}</tr></thead>
        <tbody>
          {rows.map(([name = '', ...cells], index) => (
            <tr key={index}>
              <th scope="row">{inline(name, pageOf)}</th>
              {cells.map((cell, column) => <td key={column}><bdi>{inline(cell, pageOf)}</bdi></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Lines({ lines, pageOf }: { lines: string[]; pageOf: PageOf }) {
  const parts: ReactNode[] = [];
  let items: string[] = [];
  const endList = () => {
    if (items.length > 0) parts.push(<ul key={parts.length}>{items.map((item, index) => <li key={index} dir="auto">{inline(item, pageOf)}</li>)}</ul>);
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
      ? <p key={parts.length} dir="auto">{inline(line, pageOf)}</p>
      : <h3 key={parts.length} dir="auto">{inline(heading, pageOf)}</h3>);
  }
  endList();
  return parts;
}
