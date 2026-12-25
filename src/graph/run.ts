import { randomUUID } from 'node:crypto';
import { Command, type BaseCheckpointSaver } from '@langchain/langgraph';
import { createLogger, type Logger } from '../log.ts';
import { ProfileSchema, type Profile } from '../profile.ts';
import { buildGraph, DEFAULT_LIMITS, type GraphDeps } from './graph.ts';
import { runMetrics, type AgentState, type AgentStateValue } from './state.ts';

export interface AgentOptions extends Omit<GraphDeps, 'limits' | 'now' | 'log'> {
  checkpointer: BaseCheckpointSaver;
  limits?: Partial<GraphDeps['limits']>;
  now?: () => Date;
  /** Writes to stderr when left out. */
  log?: Logger;
}

/** LangChain sends full traces to an outside service when one of these is `true`. */
const TRACING_VARIABLES = [
  'LANGSMITH_TRACING_V2',
  'LANGCHAIN_TRACING_V2',
  'LANGSMITH_TRACING',
  'LANGCHAIN_TRACING',
];

function refuseTracing(): void {
  const on = TRACING_VARIABLES.filter((name) => process.env[name]?.toLowerCase() === 'true');
  if (on.length > 0) {
    throw new Error(`Unset ${on.join(', ')}: it sends the profile and decisions outside the project`);
  }
}

/** Runs the graph and keeps the `runs` table in step with it. */
export class TendersAgent {
  readonly #deps: GraphDeps;
  readonly #graph: ReturnType<typeof buildGraph>;

  constructor({ checkpointer, limits, now = () => new Date(), log = createLogger(), ...deps }: AgentOptions) {
    refuseTracing();
    this.#deps = { ...deps, now, log, limits: { ...DEFAULT_LIMITS, ...limits } };
    this.#graph = buildGraph(this.#deps, checkpointer);
  }

  /** Starts a run. When it fails, `resume` with the same id continues from the last finished step. */
  async start(profile: Profile, runId: string = randomUUID()): Promise<AgentStateValue> {
    const checked = ProfileSchema.parse(profile);
    return this.#alone(runId, { profile: checked.id }, () => {
      this.#deps.store.startRun(runId, checked.id, this.#deps.now());
      return this.#invoke(runId, { runId, profile: checked });
    });
  }

  /** Continues a run that failed or whose process crashed. */
  async resume(runId: string): Promise<AgentStateValue> {
    return this.#alone(runId, { resumed: true }, () => {
      this.#deps.store.reopenRun(runId);
      // The source may answer again, so searches that it cut short can continue.
      return this.#invoke(runId, new Command<unknown, typeof AgentState.Update, never>({ update: { sourceFailure: null } }));
    });
  }

  /**
   * Logs how the run went. Fails when another run is still working, before anything is written or
   * paid for.
   */
  async #alone(runId: string, about: object, work: () => Promise<AgentStateValue>): Promise<AgentStateValue> {
    const log = this.#deps.log.child({ runId });
    const { maxSteps, maxCostUsd } = this.#deps.limits;
    const startedAt = performance.now();
    const ms = () => Math.round(performance.now() - startedAt);
    log.info({ ...about, maxSteps, maxCostUsd }, 'run started');
    try {
      const release = this.#deps.store.lockRuns();
      let state: AgentStateValue;
      try {
        state = await work();
      } finally {
        release();
      }
      const { searched, problems } = state;
      log.info({ ms: ms(), ...runMetrics(state), searched, problems: problems.length }, 'run finished');
      return state;
    } catch (err) {
      log.error({ ms: ms(), err }, 'run failed');
      throw err;
    }
  }

  async #invoke(
    runId: string,
    input: { runId: string; profile: Profile } | Command<unknown, typeof AgentState.Update, never>,
  ): Promise<AgentStateValue> {
    const config = { configurable: { thread_id: runId } };
    try {
      return await this.#graph.invoke(input, {
        ...config,
        // Save each step before the next one starts, so that a crash does not repeat a paid step.
        durability: 'sync',
        // Only a safety net: `chooseNext` ends the run at maxSteps. A search that began just before
        // that, the report and the saving still follow.
        recursionLimit: this.#deps.limits.maxSteps + this.#deps.limits.maxQueries + 10,
      });
    } catch (error) {
      const { store, now } = this.#deps;
      let metrics = null;
      try {
        const saved = (await this.#graph.getState(config)).values as Partial<AgentStateValue>;
        if (saved.fetched) metrics = runMetrics(saved as AgentStateValue);
      } catch {
        // The saved state may be what failed. The first error is the one to report.
      }
      store.failRun(runId, error instanceof Error ? `${error.name}: ${error.message}` : String(error), metrics, now());
      throw error;
    }
  }
}
