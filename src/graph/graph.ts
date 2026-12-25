import { END, START, StateGraph, type BaseCheckpointSaver } from '@langchain/langgraph';
import { quote, quoteNumber, type Logger } from '../log.ts';
import type { Profile } from '../profile.ts';
import { isSourceFailure, OutsideVisitWindowError } from '../source/polite-fetcher.ts';
import type { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { RESULTS_PER_PAGE } from '../source/mr-gov-il/urls.ts';
import { dedupeTenders, type Tender, type TenderDetails } from '../source/tender.ts';
import type { TenderStore } from '../store/store.ts';
import { BIDDABLE_STATUSES, filterTenders } from './filter.ts';
import type { AgentModels } from './models.ts';
import { renderReport } from './report.ts';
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
  pagesPerQuery: 3,
};

export interface GraphDeps {
  source: Pick<MrGovIlSource, 'searchTenders' | 'getTenderDetails'>;
  store: TenderStore;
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
  const unclear = Object.values(state.decisions)
    .filter((d) => d.verdict === 'unclear' && !asked.has(d.publicationNumber))
    .map((d) => d.publicationNumber);
  // A page that always fails must not keep the others from being read, in this run or the next.
  return (
    unclear.find((number) => !state.unreadable.includes(number)) ??
    state.unreadable.find((number) => unclear.includes(number))
  );
}

export type NextStep = 'evaluate' | 'fetch' | 'investigate' | 'refine_search' | 'compose_report';

/** Chooses the next step from what the run has found so far. */
export function chooseNext(state: AgentStateValue): NextStep {
  const { limits } = state;
  if (state.steps >= limits.maxSteps || state.costUsd >= limits.maxCostUsd) return 'compose_report';
  if (waiting(state).length > 0) return 'evaluate';
  if (state.sourceFailure) return 'compose_report';
  // Left over from before the run was resumed.
  if (state.queries.length > 0) return 'fetch';
  const unclear = nextUnclear(state);
  if (unclear && !state.unreadable.includes(unclear)) return 'investigate';
  if (matches(state).length < limits.minMatches && state.refinements < limits.maxRefinements) {
    return 'refine_search';
  }
  // A page that failed before comes last, because failing again ends the search.
  return unclear ? 'investigate' : 'compose_report';
}

const problemOf = (step: string, { problem }: { problem?: string }) => (problem ? [`${step}: ${problem}`] : []);

/** Keeps one answer for each tender we asked about, and reports the rest. */
function accept(
  asked: readonly string[],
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
    if (asked.includes(number)) decisions[number] = { ...checked.data, decidedBy };
    else problems.push(`${decidedBy}: answer about ${quoteNumber(number)}, which was not asked`);
  }
  for (const number of asked) {
    if (!decisions[number]) problems.push(`${decidedBy}: no answer about ${number}`);
  }
  return { decisions, problems };
}

/** Drops the fields that only a tender page has. */
function toTender(details: TenderDetails): Tender {
  const tender: Partial<TenderDetails> = { ...details };
  delete tender.submissionOpensAt;
  delete tender.topics;
  delete tender.documents;
  delete tender.problems;
  return tender as Tender;
}

type Update = { steps: number } & Partial<Pick<AgentStateValue, 'costUsd' | 'problems' | 'sourceFailure'>>;

/**
 * Logs when a step starts and how it ended. The start has its own line because a step that hangs,
 * or whose process is killed, never writes the second one.
 */
function logged<T extends Update>(log: Logger, step: string, node: (state: AgentStateValue) => T | Promise<T>) {
  return async (state: AgentStateValue): Promise<T> => {
    const stepLog = log.child({ runId: state.runId, step });
    const startedAt = performance.now();
    const ms = () => Math.round(performance.now() - startedAt);
    stepLog.info('step started');
    let update: T;
    try {
      update = await node(state);
    } catch (err) {
      stepLog.error({ ms: ms(), err }, 'step failed');
      throw err;
    }
    for (const problem of update.problems ?? []) stepLog.warn({ problem }, 'problem');
    if (update.sourceFailure) stepLog.warn({ problem: update.sourceFailure }, 'source failed');
    stepLog.info({ ms: ms(), costUsd: update.costUsd ?? 0 }, 'step finished');
    return update;
  };
}

export function buildGraph(deps: GraphDeps, checkpointer: BaseCheckpointSaver) {
  const { source, store, models, now, log } = deps;
  const nextSteps: NextStep[] = ['evaluate', 'fetch', 'investigate', 'refine_search', 'compose_report'];
  // A resumed run can reach a step days after the last one, when deadlines have passed and another
  // run has decided on the same tenders. So the steps that depend on these facts check them again.
  const check = (
    tenders: readonly Tender[],
    { profile, runId }: { profile: Profile; runId: string },
    exclusions = profile.exclusions,
  ) => filterTenders(tenders, { now: now(), exclusions, decided: store.decidedNumbers(profile, runId) });
  // An empty query would search the whole site.
  const newQueries = (answer: readonly string[], { searched, limits }: AgentStateValue) =>
    [...new Set(answer.map((q) => q.replace(/[:\s]+/g, ' ').trim()))]
      .filter((q) => q && !searched.includes(q))
      .slice(0, limits.maxQueries);

  return new StateGraph(AgentState)
    .addNode('plan_search', logged(log, 'plan_search', async (state) => {
      const answer = await models.planSearch(state.profile);
      return {
        queries: newQueries(answer.value, state),
        problems: problemOf('plan_search', answer),
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('fetch', logged(log, 'fetch', async (state) => {
      const [text, ...queries] = state.queries;
      if (text === undefined) return { steps: 1 };
      let result;
      try {
        result = await source.searchTenders({
          text,
          statuses: BIDDABLE_STATUSES,
          maxPages: state.limits.pagesPerQuery,
        });
      } catch (error) {
        // With nothing read yet there is nothing to report, so fail and let the run be resumed.
        if (state.fetched.length === 0 || !isSourceFailure(error)) throw error;
        return { sourceFailure: `${error.name}: ${error.message}`, steps: 1 };
      }
      const fetched = dedupeTenders([...state.fetched, ...result.tenders]);
      if (result.failure && fetched.length === 0) throw new Error(result.failure);
      const problems = [...result.problems];
      if (!result.complete) {
        const readAll = result.pagesRead * RESULTS_PER_PAGE >= result.total;
        const why = readAll
          ? 'the list changed while reading, or a page did not show all its results, so a tender may be missing'
          : `read ${result.pagesRead} pages of ${result.total} results`;
        problems.push(`search ${JSON.stringify(text)}: ${why}`);
      }
      return {
        fetched,
        // A search that was cut short stays waiting, for when the run is resumed.
        queries: result.failure ? state.queries : queries,
        sourceFailure: result.failure,
        searched: [text],
        problems,
        steps: 1,
      };
    }))
    .addNode('filter', logged(log, 'filter', (state) => {
      const { kept, removed } = check(state.fetched, state);
      return {
        candidates: kept,
        removed,
        unreadable: [...new Set([...store.unreadableNumbers(), ...state.unreadable])],
        steps: 1,
      };
    }))
    .addNode('evaluate', logged(log, 'evaluate', async (state) => {
      const { kept, removed } = check(state.fetched, state);
      const batch = waiting({ ...state, candidates: kept }).slice(0, state.limits.evaluateBatch);
      if (batch.length === 0) return { candidates: kept, removed, steps: 1 };
      const answer = await models.evaluate(state.profile, batch);
      const asked = batch.map((t) => t.publicationNumber);
      const { decisions, problems } = accept(asked, answer.value, 'evaluate');
      return {
        decisions,
        problems: [...problemOf('evaluate', answer), ...problems],
        candidates: kept,
        removed,
        evaluated: asked,
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('investigate', logged(log, 'investigate', async (state) => {
      const number = nextUnclear(state);
      if (!number) throw new Error('investigate was reached with no unclear tender');
      let details: TenderDetails;
      try {
        details = await source.getTenderDetails(number);
      } catch (error) {
        const problem = `investigate: cannot read ${number}: ${(error as Error).message}`;
        // Report what was found. The tenders that are still unclear wait for the next run.
        if (isSourceFailure(error)) {
          // Closing time says nothing about this page.
          const failed = error instanceof OutsideVisitWindowError ? [] : [number];
          return {
            sourceFailure: `${error.name}: ${error.message}`,
            unreadable: [...state.unreadable.filter((n) => !failed.includes(n)), ...failed],
            failedPages: failed,
            problems: [problem],
            steps: 1,
          };
        }
        return { investigated: [number], problems: [problem], steps: 1 };
      }
      // The page is newer than the search result, so the report and the database use it.
      const tender = toTender(details);
      const fetched = state.fetched.map((t) => (t.publicationNumber === number ? tender : t));
      const read = { fetched, investigated: [number], steps: 1 };
      if (check([tender], state, []).kept.length === 0) {
        return { ...read, problems: [`investigate: ${number} cannot be bid on any more, or was already decided`] };
      }
      const answer = await models.investigate(state.profile, details);
      const { decisions, problems } = accept([number], answer.value ? [answer.value] : [], 'investigate');
      return {
        ...read,
        decisions,
        problems: [...problemOf('investigate', answer), ...problems],
        costUsd: answer.costUsd,
      };
    }))
    .addNode('refine_search', logged(log, 'refine_search', async (state) => {
      const answer = await models.refineSearch(state.profile, state.searched);
      return {
        queries: newQueries(answer.value, state),
        refinements: 1,
        problems: problemOf('refine_search', answer),
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('compose_report', logged(log, 'compose_report', (state) => {
      const entries = check(state.fetched, state, []).kept.flatMap((tender) => {
        const decision = state.decisions[tender.publicationNumber];
        const show =
          decision?.verdict === 'match' ||
          (decision?.verdict === 'unclear' && decision.decidedBy === 'investigate');
        return show ? [{ tender, decision }] : [];
      });
      if (entries.length === 0) return { reported: [], report: null, steps: 1 };
      const reported = entries.map((e) => e.tender.publicationNumber);
      return { reported, report: renderReport(entries), steps: 1 };
    }))
    .addNode('persist', logged(log, 'persist', (state) => {
      // The step that is running now is not in the state yet.
      const metrics = runMetrics(state);
      store.completeRun({
        runId: state.runId,
        profile: state.profile,
        at: now(),
        tenders: state.fetched,
        pagesRead: state.investigated,
        pagesFailed: state.failedPages.filter((n) => !state.investigated.includes(n)),
        decisions: finalDecisions(state),
        metrics: { ...metrics, steps: metrics.steps + 1 },
        report: state.report,
        sourceFailure: state.sourceFailure,
      });
      return { steps: 1 };
    }))
    .addEdge(START, 'plan_search')
    .addEdge('plan_search', 'fetch')
    .addConditionalEdges('fetch', (state) => (state.queries.length > 0 && !state.sourceFailure ? 'fetch' : 'filter'), ['fetch', 'filter'])
    .addConditionalEdges('filter', chooseNext, nextSteps)
    .addConditionalEdges('evaluate', chooseNext, nextSteps)
    .addConditionalEdges('investigate', chooseNext, nextSteps)
    .addEdge('refine_search', 'fetch')
    .addEdge('compose_report', 'persist')
    .addEdge('persist', END)
    .compile({ checkpointer });
}
