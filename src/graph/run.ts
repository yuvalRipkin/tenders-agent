import { randomUUID } from 'node:crypto';
import { Command, type BaseCheckpointSaver } from '@langchain/langgraph';
import { ProfileSchema, type Profile } from '../profile.ts';
import { buildGraph, DEFAULT_LIMITS, type GraphDeps } from './graph.ts';
import { runMetrics, type AgentState, type AgentStateValue, type Limits } from './state.ts';

/** The state of a finished run shows each of its steps, so the runs of the last week stay readable. */
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;

export interface AgentOptions extends Omit<GraphDeps, 'now'> {
  checkpointer: BaseCheckpointSaver;
  /** For new runs. A resumed run keeps the limits it was started with. */
  limits?: Partial<Limits>;
  now?: () => Date;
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

const configOf = (runId: string) => ({ configurable: { thread_id: runId } });

/** Runs the graph and keeps the `runs` table in step with it. */
export class TendersAgent {
  readonly #deps: GraphDeps;
  readonly #limits: Limits;
  readonly #checkpointer: BaseCheckpointSaver;
  readonly #graph: ReturnType<typeof buildGraph>;

  constructor({ checkpointer, limits, now = () => new Date(), ...deps }: AgentOptions) {
    refuseTracing();
    this.#deps = { ...deps, now };
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
    this.#checkpointer = checkpointer;
    this.#graph = buildGraph(this.#deps, checkpointer);
  }

  /** Starts a run. When it fails, `resume` with the same id continues from the last finished step. */
  async start(profile: Profile, runId: string = randomUUID()): Promise<AgentStateValue> {
    const checked = ProfileSchema.parse(profile);
    return this.#alone(() => {
      this.#deps.store.startRun(runId, checked.id, this.#deps.now());
      return this.#invoke(runId, { runId, profile: checked, limits: this.#limits }, this.#limits);
    });
  }

  /** Continues a run that failed or whose process crashed. */
  async resume(runId: string): Promise<AgentStateValue> {
    return this.#alone(async () => {
      const saved = (await this.#graph.getState(configOf(runId))).values as Partial<AgentStateValue>;
      const limits = saved.limits ?? this.#limits;
      this.#deps.store.reopenRun(runId);
      // The source may answer again, so searches that it cut short can continue.
      return this.#invoke(runId, new Command<unknown, typeof AgentState.Update, never>({ update: { sourceFailure: null, limits } }), limits);
    });
  }

  /** Fails when another run is still working, before anything is written or paid for. */
  async #alone(work: () => Promise<AgentStateValue>): Promise<AgentStateValue> {
    const release = this.#deps.store.lockRuns();
    try {
      const state = await work();
      await this.#forgetOldRuns();
      return state;
    } finally {
      release();
    }
  }

  /** Deletes the saved graph state of old finished runs. Their results stay in the database. */
  async #forgetOldRuns(): Promise<void> {
    const { store, now } = this.#deps;
    try {
      for (const id of store.completedBefore(new Date(now().getTime() - KEEP_FINISHED_MS))) {
        await this.#checkpointer.deleteThread(id);
      }
    } catch (error) {
      // The run itself is done and saved. The next one tries again.
      console.error(`Could not delete the state of old runs: ${(error as Error).message}`);
    }
  }

  async #invoke(
    runId: string,
    input: { runId: string; profile: Profile; limits: Limits } | Command<unknown, typeof AgentState.Update, never>,
    limits: Limits,
  ): Promise<AgentStateValue> {
    const config = configOf(runId);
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
      store.failRun(runId, error instanceof Error ? `${error.name}: ${error.message}` : String(error), metrics, now());
      throw error;
    }
  }
}
