import { END, START, StateGraph, type BaseCheckpointSaver } from '@langchain/langgraph';
import { quote, quoteNumber, type Logger } from '../log.ts';
import type { Profile } from '../profile.ts';
import type { Tender } from '../source/tender.ts';
import type { TenderStore } from '../store/store.ts';
import { traceModels, Tracer } from '../trace.ts';
import { filterTenders } from './filter.ts';
import type { AgentModels } from './models.ts';
import { renderReport } from './report.ts';
import { fingerprint, shownToEvaluate, shownToInvestigate } from './shown.ts';
import {
  AgentState,
  finalDecisions,
  JudgmentSchema,
  matches,
  runMetrics,
  type AgentStateValue,
  type Decision,
  type Limits,
} from './state.ts';

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 100,
  maxCostUsd: 0.04,
  minMatches: 3,
  maxRefinements: 2,
  evaluateBatch: 10,
  maxQueries: 5,
};

export interface GraphDeps {
  /** The graph reads tenders only from here, and never from the site. See `syncTenders`. */
  store: TenderStore;
  /** Before each request they must save its highest cost with `store.setPendingCost`. See `OnRequest`. */
  models: AgentModels;
  now: () => Date;
  log: Logger;
}

function waiting(state: AgentStateValue): Tender[] {
  const asked = new Set(state.evaluated);
  return state.candidates.filter((t) => !asked.has(t.publicationNumber));
}

function nextUnclear(state: AgentStateValue): string | undefined {
  const asked = new Set(state.investigated);
  return Object.values(state.decisions).find((d) => d.verdict === 'unclear' && !asked.has(d.publicationNumber))
    ?.publicationNumber;
}

export type NextStep = 'evaluate' | 'investigate' | 'refine_search' | 'compose_report';

/** The steps that ask a model. */
const PAID_STEPS: ReadonlySet<string> = new Set(['plan_search', 'evaluate', 'investigate', 'refine_search']);

const outOfBudget = ({ costUsd, limits }: AgentStateValue) => costUsd >= limits.maxCostUsd;

/** Chooses the next step from what the run has found so far. */
export function chooseNext(state: AgentStateValue): NextStep {
  const { limits } = state;
  if (state.steps >= limits.maxSteps || outOfBudget(state)) return 'compose_report';
  if (waiting(state).length > 0) return 'evaluate';
  if (nextUnclear(state)) return 'investigate';
  if (matches(state).length < limits.minMatches && state.refinements < limits.maxRefinements) {
    return 'refine_search';
  }
  return 'compose_report';
}

const problemOf = (step: string, { problem }: { problem?: string }) => (problem ? [`${step}: ${problem}`] : []);

/** Keeps one answer for each tender we asked about, and reports the rest. */
function accept(
  /** What the model was shown about each publication number. */
  shown: ReadonlyMap<string, string>,
  answers: readonly unknown[],
  decidedBy: Decision['decidedBy'],
): { decisions: Record<string, Decision>; problems: string[] } {
  const decisions: Record<string, Decision> = {};
  const problems: string[] = [];
  for (const answer of answers) {
    // An invalid answer would otherwise fail the run when it is saved, after it was paid for.
    const checked = JudgmentSchema.safeParse(answer);
    if (!checked.success) {
      problems.push(`${decidedBy}: invalid answer ${quote(JSON.stringify(answer))}: ${checked.error.message}`);
      continue;
    }
    const number = checked.data.publicationNumber;
    const seen = shown.get(number);
    if (seen !== undefined) decisions[number] = { ...checked.data, decidedBy, seen };
    else problems.push(`${decidedBy}: answer about ${quoteNumber(number)}, which was not asked`);
  }
  for (const number of shown.keys()) {
    if (!decisions[number]) problems.push(`${decidedBy}: no answer about ${number}`);
  }
  return { decisions, problems };
}

type Update = { steps: number } & Partial<Pick<AgentStateValue, 'costUsd' | 'problems'>>;

/**
 * Traces a step, and logs when it starts and how it ended. The start has its own line because a step that hangs,
 * or whose process is killed, never writes the second one.
 */
function logged<T extends Update>({ log, store, trace }: GraphDeps & { trace: Tracer }, step: string, node: (state: AgentStateValue) => T | Promise<T>) {
  return async (state: AgentStateValue): Promise<T | Update> => {
    const stepLog = log.child({ runId: state.runId, step });
    const startedAt = performance.now();
    const ms = () => Math.round(performance.now() - startedAt);
    stepLog.info('step started');
    let update: T | Update;
    try {
      update = await trace.step<T | Update>(state.runId, step, () => {
        // A resumed run starts at the step that failed, and what that attempt can have cost now counts.
        if (PAID_STEPS.has(step) && outOfBudget(state)) {
          // Without a plan there is nothing to report either, so say that the run failed.
          if (step === 'plan_search') throw new Error('The lost request can have used up the budget. Start a new run');
          return { steps: 1 };
        }
        // The state that this step starts from is saved, and holds the cost of all earlier requests.
        store.setPendingCost(state.runId, 0);
        return node(state);
      });
    } catch (err) {
      stepLog.error({ ms: ms(), err }, 'step failed');
      throw err;
    }
    for (const problem of update.problems ?? []) stepLog.warn({ problem }, 'problem');
    stepLog.info({ ms: ms(), costUsd: update.costUsd ?? 0 }, 'step finished');
    return update;
  };
}

export function buildGraph(deps: GraphDeps, checkpointer: BaseCheckpointSaver) {
  const { store, now } = deps;
  const trace = new Tracer(deps);
  const models = traceModels(deps.models, trace);
  const traced = { ...deps, trace };
  const nextSteps: NextStep[] = ['evaluate', 'investigate', 'refine_search', 'compose_report'];
  /** The tenders as they are saved now. */
  const current = (tenders: readonly Tender[]) => tenders.flatMap((t) => store.getTender(t.publicationNumber) ?? []);
  // A resumed run can reach a step days after the last one, when deadlines have passed, a sync has
  // changed the tenders and another run has decided on them. So each step that depends on these
  // facts checks them again.
  const check = (
    tenders: readonly Tender[],
    { profile, runId }: { profile: Profile; runId: string },
    exclusions = profile.exclusions,
  ) => trace.tool(
    'check_tenders',
    {},
    () => filterTenders(current(tenders), { now: now(), exclusions, decided: store.decidedNumbers(profile, runId) }),
    ({ kept, removedNumbers }) => ({ kept: kept.map((t) => t.publicationNumber), removed: removedNumbers }),
  );
  /** Chooses the next step, and keeps the facts it chose by in the trace. */
  const choose = (state: AgentStateValue): NextStep => {
    const next = chooseNext(state);
    const { limits, costUsd, refinements } = state;
    trace.choice(state.runId, next, {
      notJudged: waiting(state).length,
      unclear: nextUnclear(state) !== undefined,
      matches: matches(state).length,
      matchesWanted: limits.minMatches,
      refinements,
      costUsd,
      maxCostUsd: limits.maxCostUsd,
    });
    return next;
  };
  const search = (query: string) =>
    trace.tool('search_tenders', { query }, () => store.searchTenders(query), (found) => ({ found: found.map((t) => t.publicationNumber) }));
  // An empty query would search the whole site.
  const newQueries = (answer: readonly string[], { searched, limits }: AgentStateValue) =>
    [...new Set(answer.map((q) => q.replace(/[:\s]+/g, ' ').trim()))]
      .filter((q) => q && !searched.includes(q))
      .slice(0, limits.maxQueries);

  return new StateGraph(AgentState)
    .addNode('plan_search', logged(traced, 'plan_search', async (state) => {
      const answer = await models.planSearch(state.profile);
      return {
        queries: newQueries(answer.value, state),
        problems: problemOf('plan_search', answer),
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('fetch', logged(traced, 'fetch', (state) => {
      const [text, ...queries] = state.queries;
      if (text === undefined) return { steps: 1 };
      const found = new Map([...state.fetched, ...search(text)].map((t) => [t.publicationNumber, t]));
      return { fetched: [...found.values()], queries, searched: [text], steps: 1 };
    }))
    .addNode('filter', logged(traced, 'filter', (state) => {
      const { kept, removed } = check(state.fetched, state);
      return { candidates: kept, removed, steps: 1 };
    }))
    .addNode('evaluate', logged(traced, 'evaluate', async (state) => {
      const { kept, removed } = check(state.fetched, state);
      const batch = waiting({ ...state, candidates: kept }).slice(0, state.limits.evaluateBatch);
      if (batch.length === 0) return { candidates: kept, removed, steps: 1 };
      const answer = await models.evaluate(state.profile, batch);
      const shown = new Map(batch.map((t) => [t.publicationNumber, fingerprint(shownToEvaluate(t))]));
      const { decisions, problems } = accept(shown, answer.value, 'evaluate');
      return {
        decisions,
        problems: [...problemOf('evaluate', answer), ...problems],
        candidates: kept,
        removed,
        evaluated: [...shown.keys()],
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('investigate', logged(traced, 'investigate', async (state) => {
      const number = nextUnclear(state);
      if (!number) throw new Error('investigate was reached with no unclear tender');
      const read = { investigated: [number], steps: 1 };
      const details = trace.tool('get_tender_details', { publicationNumber: number }, () => store.getTenderDetails(number), (page) => ({ saved: page !== null }));
      if (!details) return { ...read, problems: [`investigate: the page of ${number} was not saved yet`] };
      if (check([details], state, []).kept.length === 0) {
        return { ...read, problems: [`investigate: ${number} cannot be bid on any more, or was already decided`] };
      }
      const answer = await models.investigate(state.profile, details);
      const shown = new Map([[number, fingerprint(shownToInvestigate(details))]]);
      const { decisions, problems } = accept(shown, answer.value ? [answer.value] : [], 'investigate');
      return {
        ...read,
        decisions,
        problems: [...problemOf('investigate', answer), ...problems],
        costUsd: answer.costUsd,
      };
    }))
    .addNode('refine_search', logged(traced, 'refine_search', async (state) => {
      const answer = await models.refineSearch(state.profile, state.searched);
      return {
        queries: newQueries(answer.value, state),
        refinements: 1,
        problems: problemOf('refine_search', answer),
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('compose_report', logged(traced, 'compose_report', (state) => {
      const entries = check(state.fetched, state, []).kept.flatMap((tender) => {
        const decision = state.decisions[tender.publicationNumber];
        const show =
          decision?.verdict === 'match' ||
          (decision?.verdict === 'unclear' && decision.decidedBy === 'investigate');
        return show ? [{ tender, decision }] : [];
      });
      const updates = trace.tool(
        'check_history',
        {},
        () => store.changedSinceReported(state.profile, now()),
        (changes) => ({ changed: changes.map((c) => c.tender.publicationNumber) }),
      );
      const fetched = current(state.fetched);
      if (entries.length === 0 && updates.length === 0) return { fetched, reported: [], updates, report: null, steps: 1 };
      const reported = entries.map((e) => e.tender.publicationNumber);
      return { fetched, reported, updates, report: renderReport(entries, updates), steps: 1 };
    }))
    .addNode('persist', logged(traced, 'persist', (state) => {
      // The step that is running now is not in the state yet.
      const metrics = runMetrics(state);
      const decisions = finalDecisions(state);
      const save = () => store.completeRun({
        runId: state.runId,
        profile: state.profile,
        at: now(),
        tenders: state.fetched,
        decisions,
        updates: state.updates,
        metrics: { ...metrics, steps: metrics.steps + 1 },
        report: state.report,
      });
      trace.tool('save_match', { saved: decisions.map((d) => d.publicationNumber) }, save, () => ({}));
      return { steps: 1 };
    }))
    .addEdge(START, 'plan_search')
    .addEdge('plan_search', 'fetch')
    .addConditionalEdges('fetch', (state) => (state.queries.length > 0 ? 'fetch' : 'filter'), ['fetch', 'filter'])
    .addConditionalEdges('filter', choose, nextSteps)
    .addConditionalEdges('evaluate', choose, nextSteps)
    .addConditionalEdges('investigate', choose, nextSteps)
    .addEdge('refine_search', 'fetch')
    .addEdge('compose_report', 'persist')
    .addEdge('persist', END)
    .compile({ checkpointer });
}
