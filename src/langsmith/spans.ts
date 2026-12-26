import { createHash } from 'node:crypto';
import { clean } from '../log.ts';
import { ProfileSchema, profileVersion } from '../profile.ts';
import type { RunRecord, TraceEvent } from '../store/runs.ts';

/** What LangSmith calls a run: one piece of work inside a trace. Here a run is always a run of the agent. */
export interface Span {
  id: string;
  trace_id: string;
  parent_run_id?: string;
  /** Puts the spans of a trace in order: the time and id of each parent, and then its own. */
  dotted_order: string;
  name: string;
  run_type: 'chain' | 'tool' | 'llm';
  start_time: string;
  end_time: string;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  error?: string;
  extra: { metadata: Record<string, unknown> };
  session_name: string;
}

export interface TracedRun {
  run: RunRecord;
  /** What the run started with, as JSON: the profile and the limits. */
  input: string | null;
  events: readonly TraceEvent[];
}

const TYPES = { step: 'chain', choice: 'chain', tool: 'tool', model: 'llm' } as const;

/** A UUID of version 7. The same name always gets the same one. */
function idOf(name: string, at: string): string {
  const time = Date.parse(at).toString(16).padStart(12, '0');
  const hash = createHash('sha256').update(name).digest('hex');
  const variant = ((parseInt(hash.slice(3, 4), 16) & 3) | 8).toString(16);
  return `${time.slice(0, 8)}-${time.slice(8)}-7${hash.slice(0, 3)}-${variant}${hash.slice(4, 7)}-${hash.slice(7, 19)}`;
}

/** The place in the order fills the microseconds, so that events of one millisecond keep it. */
const timeOf = (at: string, place: number) => `${new Date(at).toISOString().slice(0, -1)}${String(Math.min(place, 999)).padStart(3, '0')}Z`;

/** Removes keys and contact details from every text inside. */
const cleaned = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_, v: unknown) => (typeof v === 'string' ? clean(v) : v)) as T;

/** Only names and numbers. The text of the profile stays here. */
function aboutProfile({ run, input }: TracedRun): { metadata: Record<string, unknown>; limits: unknown } {
  const { profile, limits } = (input ? JSON.parse(input) : {}) as { profile?: unknown; limits?: unknown };
  const checked = ProfileSchema.safeParse(profile).data;
  return { metadata: { profile: run.profileId, ...(checked ? { profile_version: profileVersion(checked) } : {}) }, limits };
}

type Content = Pick<Span, 'inputs' | 'outputs'> & { metadata?: Record<string, unknown> };

function contentOf({ kind, data: raw, costUsd }: TraceEvent): Content {
  // Cleaned before it becomes JSON text, whose escapes would hide where a number or an address begins.
  const data = cleaned(raw);
  if (kind === 'choice') return { inputs: data, outputs: {} };
  if (kind !== 'model') return { inputs: {}, outputs: data };
  const { instructions, input, asked, model, inputTokens, outputTokens, outputCostUsd, ...answer } = data;
  const inputs = instructions
    ? { messages: [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(cleaned(JSON.parse(String(input)))) }] }
    // A request that failed, or a run from before the question was saved.
    : { asked };
  const outputs = { messages: [{ role: 'assistant', content: JSON.stringify(answer) }] };
  if (!model) return { inputs, outputs: answer };
  const split = typeof outputCostUsd === 'number' ? { input_cost: costUsd - outputCostUsd, output_cost: outputCostUsd } : {};
  return {
    inputs,
    outputs,
    metadata: {
      ls_model_name: model,
      usage_metadata: {
        input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: Number(inputTokens) + Number(outputTokens),
        // Our own price of the answer, so that LangSmith does not work out another one.
        ...split, total_cost: costUsd,
      },
    },
  };
}

/**
 * One trace for these events: a span for the run, one for each step under it, and the calls of a step
 * under that. A run that was resumed after its trace was sent gets a second trace, in the same thread.
 */
export function toSpans(traced: TracedRun, project: string): Span[] {
  const { run, events } = traced;
  const [first, last] = [events[0], events.at(-1)];
  if (!first || !last) return [];
  const about = aboutProfile(traced);
  // LangSmith groups traces with the same thread_id, and counts only spans that have it.
  const common = { thread_id: run.id, ...about.metadata };
  const endOf = (e: TraceEvent) => Date.parse(e.startedAt) + (e.ms ?? 0);

  const span = (key: string, at: string, place: number, parent: Span | null, rest: Pick<Span, 'name' | 'run_type'> & Content & { end: number; error: string | null }): Span => {
    const { metadata, end, error, inputs, outputs, ...named } = rest;
    // The same for the same events, so that LangSmith knows a trace that is sent again. With the last
    // event, because a trace that has grown since is a new one.
    const id = idOf(`${run.id}:${last.id}:${key}`, at);
    const start = timeOf(at, place);
    const order = `${start.replace(/[-:.]/g, '')}${id}`;
    return {
      ...named,
      id,
      trace_id: parent?.trace_id ?? id,
      ...(parent ? { parent_run_id: parent.id } : {}),
      dotted_order: parent ? `${parent.dotted_order}.${order}` : order,
      start_time: start,
      // Not before the start, whose microseconds are made up.
      end_time: timeOf(new Date(end).toISOString(), 999),
      inputs: cleaned(inputs),
      outputs: cleaned(outputs),
      ...(error ? { error: clean(error) } : {}),
      extra: { metadata: { ...common, ...metadata } },
      session_name: project,
    };
  };

  const root = span(`run:${first.id}`, first.startedAt, 0, null, {
    name: 'tenders run',
    run_type: 'chain',
    end: Math.max(...events.map(endOf)),
    inputs: { ...about.metadata, limits: about.limits },
    outputs: { status: run.status, metrics: run.metrics, report: run.report },
    error: run.status === 'running' ? 'The process was stopped' : run.error,
    metadata: { resumed: events[0]?.name !== 'filter' },
  });
  const spans = new Map<number, Span>();
  events.forEach((event, i) => {
    const { id, stepId, kind, name, startedAt, ms, error } = event;
    spans.set(id, span(`event:${id}`, startedAt, i + 1, (stepId === null ? null : spans.get(stepId)) ?? root, {
      name: kind === 'choice' ? `next: ${name}` : name,
      run_type: TYPES[kind],
      end: endOf(event),
      error: error ?? (ms === null ? 'It did not end' : null),
      ...contentOf(event),
    }));
  });
  return [root, ...spans.values()];
}
