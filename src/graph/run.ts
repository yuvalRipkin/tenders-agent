import { randomUUID } from 'node:crypto';
import { Command, type BaseCheckpointSaver } from '@langchain/langgraph';
import { createLogger, type Logger } from '../log.ts';
import { ProfileSchema, type Profile } from '../profile.ts';
import { buildGraph, DEFAULT_LIMITS, type GraphDeps } from './graph.ts';
import { runMetrics, type AgentState, type AgentStateValue, type Limits } from './state.ts';

/** The state of a finished run shows each of its steps, so the runs of the last week stay readable. */
export const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;

export interface AgentOptions extends Omit<GraphDeps, 'now' | 'log'> {
  checkpointer: BaseCheckpointSaver;
  /** For new runs. A resumed run keeps the limits it was started with. */
  limits?: Partial<Limits>;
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

export function refuseTracing(): void {
  const on = TRACING_VARIABLES.filter((name) => process.env[name]?.toLowerCase() === 'true');
  if (on.length > 0) {
    throw new Error(`Unset ${on.join(', ')}: it sends the profile and decisions outside the project`);
  }
}

interface RunInput {
  runId: string;
  profile: Profile;
  limits: Limits;
}

/** The id under which the approval and sending of a report is saved. See `ReportDelivery`. */
export const deliveryThread = (runId: string) => `delivery:${runId}`;

const configOf = (runId: string) => ({ configurable: { thread_id: runId } });

/** Runs the graph and keeps the `runs` table in step with it. */
export class TendersAgent {
  readonly #deps: GraphDeps;
  readonly #limits: Limits;
  readonly #checkpointer: BaseCheckpointSaver;
  readonly #graph: ReturnType<typeof buildGraph>;

  constructor({ checkpointer, limits, now = () => new Date(), log = createLogger(), ...deps }: AgentOptions) {
    refuseTracing();
    this.#deps = { ...deps, now, log };
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
    this.#checkpointer = checkpointer;
    this.#graph = buildGraph(this.#deps, checkpointer);
  }

  /** Starts a run. When it fails, `resume` with the same id continues from the last finished step. */
  async start(profile: Profile, runId: string = randomUUID(), { automatic = false } = {}): Promise<AgentStateValue> {
    const checked = ProfileSchema.parse(profile);
    return this.#alone(runId, () => {
      const input = { runId, profile: checked, limits: this.#limits };
      this.#deps.store.startRun(runId, checked.id, this.#deps.now(), { automatic, input: JSON.stringify(input) });
      return this.#invoke(runId, input, this.#limits);
    });
  }

  /**
   * Continues a run that failed or whose process crashed. A request whose answer was lost counts at
   * the most it can have cost, so that all attempts together stay within the budget of the run.
   */
  async resume(runId: string): Promise<AgentStateValue> {
    return this.#alone(runId, async () => {
      const { store } = this.#deps;
      const saved = (await this.#graph.getState(configOf(runId))).values as Partial<AgentStateValue>;
      const { pendingUsd = 0, input = null } = store.resumeInfo(runId) ?? {};
      store.reopenRun(runId);
      if (!saved.profile) {
        // It failed before its first step, so it starts over. Nothing was paid.
        if (!input) throw new Error(`Nothing was saved to continue run ${runId}`);
        const start = JSON.parse(input) as RunInput;
        return this.#invoke(runId, start, start.limits);
      }
      const limits = saved.limits ?? this.#limits;
      return this.#invoke(runId, new Command<unknown, typeof AgentState.Update, never>({ update: { limits, costUsd: pendingUsd } }), limits);
    });
  }

  /**
   * Logs how the run went. Fails when another run is still working, before anything is written or
   * paid for.
   */
  async #alone(runId: string, work: () => Promise<AgentStateValue>): Promise<AgentStateValue> {
    const log = this.#deps.log.child({ runId });
    const startedAt = performance.now();
    const ms = () => Math.round(performance.now() - startedAt);
    try {
      const release = this.#deps.store.lockRuns();
      let state: AgentStateValue;
      try {
        state = await work();
        await this.#forgetOldRuns(log);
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

  /** Deletes the saved graph state of old finished runs. Their results stay in the database. */
  async #forgetOldRuns(log: Logger): Promise<void> {
    const { store, now } = this.#deps;
    try {
      for (const id of store.completedBefore(new Date(now().getTime() - KEEP_FINISHED_MS))) {
        await this.#checkpointer.deleteThread(id);
        await this.#checkpointer.deleteThread(deliveryThread(id));
      }
    } catch (err) {
      // The run itself is done and saved. The next one tries again.
      log.warn({ err }, 'could not delete the state of old runs');
    }
  }

  async #invoke(
    runId: string,
    input: RunInput | Command<unknown, typeof AgentState.Update, never>,
    limits: Limits,
  ): Promise<AgentStateValue> {
    const config = configOf(runId);
    const { maxSteps, maxCostUsd } = limits;
    const about = input instanceof Command ? { resumed: true } : { profile: input.profile.id };
    this.#deps.log.info({ runId, ...about, maxSteps, maxCostUsd }, 'run started');
    try {
      return await this.#graph.invoke(input, {
        ...config,
        // Save each step before the next one starts, so that a crash does not repeat a paid step.
        durability: 'sync',
        // Only a safety net: `chooseNext` ends the run at maxSteps. A search that began just before
        // that, the report and the saving still follow.
        recursionLimit: limits.maxSteps + limits.maxQueries + 10,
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
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      store.failRun(runId, message, metrics, now());
      throw error;
    }
  }
}
