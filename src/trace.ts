import type { AgentModels, Paid } from './graph/models.ts';
import type { Judgment } from './graph/state.ts';
import { clean, type Logger } from './log.ts';
import type { TenderStore } from './store/store.ts';

/**
 * - `step`: a node of the graph
 * - `model`: one question to a model
 * - `tool`: one use of the saved tenders and the memory
 * - `choice`: which step the agent chose next, and the facts it chose by
 */
export type TraceKind = 'step' | 'model' | 'tool' | 'choice';

export interface TraceEvent {
  id: number;
  /** The step that made this call. Null for a step and for a choice. */
  stepId: number | null;
  kind: TraceKind;
  name: string;
  startedAt: string;
  /** Null when it never ended, because the process was killed. */
  ms: number | null;
  costUsd: number;
  error: string | null;
  data: Record<string, unknown>;
}

type Data = TraceEvent['data'];

const describeError = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : 'not an Error object');

interface Result {
  costUsd?: number;
  error?: unknown;
  data?: Data;
}

/**
 * Saves what a run did, event by event, so that a run that was killed shows how far it got. It holds
 * publication numbers and the answers of the models, never a page, a profile or our instructions.
 * A trace that cannot be saved does not stop the run.
 */
export class Tracer {
  readonly #store: TenderStore;
  readonly #now: () => Date;
  readonly #log: Logger;
  #runId = '';
  #stepId: number | null = null;

  constructor({ store, now, log }: { store: TenderStore; now: () => Date; log: Logger }) {
    this.#store = store;
    this.#now = now;
    this.#log = log;
  }

  /** The calls made during `work` belong to this step. The graph runs one step at a time. */
  async step<T extends { costUsd?: number }>(runId: string, name: string, work: () => T | Promise<T>): Promise<T> {
    this.#runId = runId;
    this.#stepId = null;
    const event = this.#begin('step', name);
    this.#stepId = event.id;
    return event.finish(work, (update) => ({ costUsd: update.costUsd ?? 0 }));
  }

  tool<T>(name: string, input: Data, work: () => T, output: (result: T) => Data): T {
    const event = this.#begin('tool', name);
    let result: T;
    try {
      result = work();
    } catch (err) {
      event.end(() => ({ error: err, data: input }));
      throw err;
    }
    event.end(() => ({ data: { ...input, ...output(result) } }));
    return result;
  }

  model<T>(name: string, input: Data, work: () => Promise<Paid<T>>, output: (value: T) => Data): Promise<Paid<T>> {
    return this.#begin('model', name).finish(
      work,
      ({ value, costUsd, use, problem }) => ({
        costUsd,
        data: { ...input, ...use, ...output(value), ...(problem ? { problem: clean(problem) } : {}) },
      }),
      input,
    );
  }

  choice(runId: string, next: string, facts: Data): void {
    this.#runId = runId;
    this.#stepId = null;
    this.#begin('choice', next).end(() => ({ data: facts }));
  }

  #begin(kind: TraceKind, name: string) {
    const startedAt = performance.now();
    const id = this.#try(() => this.#store.startEvent(this.#runId, { stepId: this.#stepId, kind, name }, this.#now()));
    const end = (result: () => Result) => {
      if (id === null) return;
      const ms = Math.round(performance.now() - startedAt);
      this.#try(() => {
        const { costUsd = 0, error, data = {} } = result();
        const message = error === undefined ? null : clean(describeError(error));
        this.#store.endEvent(id, { ms, costUsd, error: message, data });
      });
    };
    const finish = async <T>(work: () => T | Promise<T>, result: (value: T) => Result, input: Data = {}) => {
      let value: T;
      try {
        value = await work();
      } catch (error) {
        end(() => ({ error, data: input }));
        throw error;
      }
      end(() => result(value));
      return value;
    };
    return { id, end, finish };
  }

  #try<T>(save: () => T): T | null {
    try {
      return save();
    } catch (err) {
      this.#log.warn({ err }, 'the trace could not be saved');
      return null;
    }
  }
}

/** The fields to keep of an answer. The graph checks the answer later, so it can hold anything. */
const judgmentData = (answers: readonly (Judgment | null)[]) => ({
  judgments: answers.flatMap((a) =>
    a ? [{ publicationNumber: a.publicationNumber, verdict: a.verdict, score: a.score, confidence: a.confidence, reason: a.reason }] : [],
  ),
});

/** The same models, with every question in the trace. */
export function traceModels(models: AgentModels, trace: Tracer): AgentModels {
  const numbers = (tenders: readonly { publicationNumber: string }[]) => ({ asked: tenders.map((t) => t.publicationNumber) });
  return {
    planSearch: (profile) => trace.model('plan_search', {}, () => models.planSearch(profile), (queries) => ({ queries })),
    refineSearch: (profile, searched) => trace.model('refine_search', {}, () => models.refineSearch(profile, searched), (queries) => ({ queries })),
    evaluate: (profile, tenders) => trace.model('evaluate', numbers(tenders), () => models.evaluate(profile, tenders), judgmentData),
    investigate: (profile, tender) => trace.model('investigate', numbers([tender]), () => models.investigate(profile, tender), (answer) => judgmentData([answer])),
  };
}
