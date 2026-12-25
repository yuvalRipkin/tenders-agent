import type { RunRecord } from '../store/store.ts';
import type { TraceEvent } from './trace.ts';

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const some = (items: readonly string[], most = 8) =>
  items.length > most ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : items.join(', ');
/** One line, also when a page or a model wrote the text. */
const line = (value: unknown) =>
  (typeof value === 'string' ? value : (JSON.stringify(value) ?? '?')).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const dollars = (usd: number) => `$${usd.toFixed(4)}`;
const duration = (ms: number) => (ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} s`);

export interface RunNumbers {
  fetched: number;
  /** Removed in code, before a model saw them. */
  removed: number;
  judged: number;
  investigated: number;
  matched: number;
  costUsd: number;
  /** Time spent working. The pause before a failed run was resumed does not count. */
  ms: number | null;
}

/** The numbers of a run. Null when it saved none. */
export function runNumbers({ metrics, startedAt, finishedAt }: RunRecord, events: readonly TraceEvent[]): RunNumbers | null {
  if (!metrics) return null;
  const steps = events.filter((e) => e.kind === 'step');
  // A run from before the trace has only its start and end.
  const whole = finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : null;
  return {
    fetched: metrics.fetched,
    removed: Object.values(metrics.removed).reduce((sum, n) => sum + n, 0),
    judged: metrics.evaluated,
    investigated: metrics.investigated,
    matched: metrics.matched,
    costUsd: metrics.costUsd,
    ms: steps.length > 0 ? steps.reduce((sum, e) => sum + (e.ms ?? 0), 0) : whole,
  };
}

/** One row for each run, as a Markdown table. */
export function renderRuns(runs: readonly { run: RunRecord; numbers: RunNumbers | null }[]): string {
  const head = ['Started (UTC)', 'Run', 'Status', 'Tenders', 'Removed before the model', 'Judged', 'Closer look', 'Matched', 'Cost', 'Time'];
  const rows = runs.map(({ run, numbers: n }) => [
    run.startedAt.slice(0, 16).replace('T', ' '),
    run.id,
    run.status,
    ...(n
      ? [n.fetched, n.removed, n.judged, n.investigated, n.matched, dollars(n.costUsd), n.ms === null ? '' : duration(n.ms)]
      : ['', '', '', '', '', '', '']),
  ]);
  return [head, head.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
}

type TitleOf = (publicationNumber: string) => string | null;

/** A readable view of the trace of a run. */
export function renderTrace(run: RunRecord, events: readonly TraceEvent[], titleOf: TitleOf): string {
  const n = runNumbers(run, events);
  const lines = [`Run ${run.id}, profile ${run.profileId}: ${run.status}`];
  if (n) {
    lines.push(
      `${n.fetched} tenders, ${n.removed} removed before the model, ${n.judged} judged, ${n.investigated} looked into, ` +
        `${n.matched} matched. ${dollars(n.costUsd)}${n.ms === null ? '' : `, ${duration(n.ms)}`}`,
    );
  }
  if (events.length === 0) lines.push('', 'No trace was recorded for this run.');
  for (const event of events) {
    if (event.kind === 'step') lines.push('', `${event.name}  ${ending(event)}`);
    else if (event.kind === 'choice') lines.push(`  => next: ${event.name}  (${reason(event.data)})`);
    else lines.push(...renderCall(event, titleOf).map((text, i) => `${i === 0 ? '  ' : '      '}${text}`));
  }
  if (run.error) lines.push('', `Failed: ${line(run.error)}`);
  return lines.join('\n');
}

/** The facts that `chooseNext` chose by. */
const reason = (data: TraceEvent['data']) =>
  `${line(data['notJudged'])} not judged, ${line(data['unclear'])} unclear, ` +
  `${dollars(Number(data['costUsd']))} of ${dollars(Number(data['maxCostUsd']))} used`;

function ending({ ms, costUsd, error }: TraceEvent): string {
  if (ms === null) return 'did not end';
  return `${duration(ms)}${costUsd > 0 ? `  ${dollars(costUsd)}` : ''}${error ? `  FAILED: ${line(error)}` : ''}`;
}

function renderCall(event: TraceEvent, titleOf: TitleOf): string[] {
  const { kind, name, data } = event;
  if (kind === 'model') return renderModel(event, titleOf);
  const failed = event.error !== null || event.ms === null ? `  ${ending(event)}` : '';
  const removed = Object.entries((data['removed'] ?? {}) as Record<string, unknown>);
  return [
    `tool ${name}: ${toolResult(name, data)}${failed}`,
    // Only the filter step names them. Later checks count the same ones again.
    ...removed.flatMap(([why, numbers]) => (Array.isArray(numbers) ? [`removed, ${why} (${numbers.length}): ${some(list(numbers), 4)}`] : [])),
  ];
}

function renderModel(event: TraceEvent, titleOf: TitleOf): string[] {
  const { data } = event;
  const use = data['model'] ? ` ${line(data['model'])}, ${line(data['inputTokens'])} tokens in, ${line(data['outputTokens'])} out,` : '';
  const lines = [`model${use} ${ending(event)}`];
  for (const answer of (data['judgments'] ?? []) as Record<string, unknown>[]) {
    const number = line(answer['publicationNumber']);
    lines.push(
      `${number}: ${line(answer['verdict'])}, score ${line(answer['score'])}, confidence ${line(answer['confidence'])}`,
      `  title:  ${line(titleOf(number) ?? 'not known')}`,
      `  reason: ${line(answer['reason'])}`,
    );
  }
  if (data['problem']) lines.push(`problem: ${line(data['problem'])}`);
  return lines;
}

function toolResult(name: string, data: TraceEvent['data']): string {
  switch (name) {
    case 'open_tenders':
      return `${line(data['found'])} saved tenders are listed as open`;
    case 'check_tenders':
      return `kept ${line(data['kept'])} of ${line(data['checked'])}`;
    case 'get_tender_details':
      return `${line(data['publicationNumber'])}, ${data['saved'] ? 'read its saved page' : 'its page is not saved yet'}`;
    case 'check_history':
      return `${some(list(data['changed'])) || 'nothing'} changed in tenders reported before`;
    case 'save_match':
      return `remembered ${some(list(data['saved'])) || 'none'}`;
    default:
      return line(data);
  }
}
