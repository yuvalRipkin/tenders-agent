import { END, START, StateGraph, type BaseCheckpointSaver } from '@langchain/langgraph';
import { quote, quoteNumber, type Logger } from '../log.ts';
import type { AgentModels } from '../models/agent-models.ts';
import { isRefused } from '../models/ask.ts';
import type { Profile } from '../profile.ts';
import type { Opinion } from '../store/feedback.ts';
import type { Store } from '../store/store.ts';
import { filterTenders } from '../tender/filter.ts';
import { JudgmentSchema, type Decision } from '../tender/judgment.ts';
import { fingerprint, shownToEvaluate, shownToInvestigate } from '../tender/shown.ts';
import type { Tender } from '../tender/tender.ts';
import { renderReport } from './report.ts';
import { AgentState, byFirstLook, finalDecisions, isHesitantRejection, runMetrics, type AgentStateValue, type Limits } from './state.ts';
import { traceModels, Tracer } from './trace.ts';

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 100,
  maxCostUsd: 0.04,
  evaluateBatch: 10,
};

/** Enough to show what the person wants. With the length limits in `withOpinions`, they add at most about $0.0005 to a step. */
const MAX_OPINIONS = 20;
/** Fewer for the stronger model, where these add at most about $0.003. */
const MAX_OPINIONS_INVESTIGATE = 10;

export interface GraphDeps {
  /** The graph reads tenders only from here, and never from the site. See `syncTenders`. */
  store: Store;
  /** Before each request they must save its highest cost with `store.runs.setPendingCost`. See `OnRequest`. */
  models: AgentModels;
  now: () => Date;
  log: Logger;
}

function waiting({ candidates, evaluated }: Pick<AgentStateValue, 'candidates' | 'evaluated'>): string[] {
  const asked = new Set(evaluated);
  return candidates.filter((number) => !asked.has(number));
}

/**
 * The tenders that the title alone did not settle. A match of the first look is one of them: a title such as
 * "a system for computing tax" can be the purchase of a ready product, and only the page tells. So is a
 * hesitant rejection, because a tender that was rejected is never shown, and nobody would know it was missed.
 */
function unclear(state: AgentStateValue): Decision[] {
  const asked = new Set(state.investigated);
  const byTitleOnly = (d: Decision) => d.verdict === 'unclear' || byFirstLook(d, 'match') || isHesitantRejection(d);
  return Object.values(state.decisions).filter((d) => byTitleOnly(d) && !asked.has(d.publicationNumber));
}

/** Earlier first, and never before all. */
const byTime = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').localeCompare(b ?? '');

/**
 * An unclear tender before a match, because without a closer look the unclear one is not shown at all, and the
 * match is shown as it is. A hesitant rejection comes last: when the budget ends first, it stays rejected, as
 * it was before it got a closer look at all. Then the most promising one, because the budget may not cover all
 * of them. A tender whose closer look already failed in an earlier run comes after the others, so that it
 * cannot use up every budget.
 */
function nextUnclear(state: AgentStateValue, store: Store): string | undefined {
  const last = store.matches.lastAsked(state.profile.id);
  const lookedAt = (d: Decision) => last.get(d.publicationNumber)?.investigatedAt;
  const order = (d: Decision) => (d.verdict === 'unclear' ? 0 : d.verdict === 'match' ? 1 : 2);
  return unclear(state).sort((a, b) => order(a) - order(b) || byTime(lookedAt(a), lookedAt(b)) || b.score - a.score)[0]?.publicationNumber;
}

export type NextStep = 'evaluate' | 'investigate' | 'compose_report';

/** The steps that ask a model. */
const PAID_STEPS: ReadonlySet<string> = new Set(['evaluate', 'investigate']);

const outOfBudget = ({ costUsd, limits }: AgentStateValue) => costUsd >= limits.maxCostUsd;

/** Chooses the next step from what the run has found so far. */
export function chooseNext(state: AgentStateValue): NextStep {
  const { limits } = state;
  if (state.steps >= limits.maxSteps || outOfBudget(state)) return 'compose_report';
  if (waiting(state).length > 0) return 'evaluate';
  if (unclear(state).length > 0) return 'investigate';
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

type Update = { steps: number } & Partial<Pick<AgentStateValue, 'costUsd' | 'problems' | 'investigated'>>;

/**
 * Traces a step, and logs when it starts and how it ended. The start has its own line because a step
 * that hangs, or whose process is killed, never writes the second one.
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
          // Then nothing was judged, so say that the run failed.
          if (state.evaluated.length === 0) throw new Error('The lost request can have used up the budget. Start a new run');
          // The lost closer look counts as one, so that the next run starts with another tender.
          const lost = step === 'investigate' ? nextUnclear(state, store) : undefined;
          return { steps: 1, ...(lost ? { investigated: [lost] } : {}) };
        }
        // The state that this step starts from is saved, and holds the cost of all earlier requests.
        store.runs.setPendingCost(state.runId, 0);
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
  const nextSteps: NextStep[] = ['evaluate', 'investigate', 'compose_report'];
  /** The tenders as they are saved now. */
  const current = (numbers: readonly string[]) => numbers.flatMap((number) => store.tenders.getTender(number) ?? []);
  /**
   * Asks with the newest opinions of the person. The text of one of them can make the provider refuse
   * every request, so a refused one, which costs nothing, is asked again without them.
   */
  const withOpinions = async <T extends { problem?: string }>(profile: Profile, most: number, ask: (opinions: Opinion[]) => Promise<T>): Promise<T> => {
    const opinions = store.feedback.recentOpinions(profile.id, most);
    try {
      return await ask(opinions);
    } catch (error) {
      if (!isRefused(error) || opinions.length === 0) throw error;
      const answer = await ask([]);
      return { ...answer, problem: ['refused with the opinions of the person, so asked without them', answer.problem].filter(Boolean).join('; ') };
    }
  };
  // A resumed run can reach a step days after the last one, when deadlines have passed, a sync has
  // changed the tenders and another run has decided on them. So each step that depends on these
  // facts checks them again.
  const check = (
    tenders: readonly Tender[],
    { profile, runId }: { profile: Profile; runId: string },
    exclusions = profile.exclusions,
    /** The filter step names the tenders. Later checks repeat most of them, so they only count. */
    named = false,
  ) => trace.tool(
    'check_tenders',
    { checked: tenders.length },
    () => filterTenders(tenders, { now: now(), exclusions, decided: store.matches.decidedNumbers(profile, runId) }),
    ({ kept, removed, removedNumbers }) => ({ kept: kept.length, removed: named ? removedNumbers : removed }),
  );
  /**
   * The open tenders that a model may see and this profile has not decided on: first the ones no
   * run asked about, newest update first, and then the ones that wait longest.
   */
  const look = (state: AgentStateValue, named = false) => {
    const open = trace.tool('open_tenders', {}, () => store.tenders.openTenders(), (tenders) => ({ found: tenders.length }));
    const { kept, removed } = check(open, state, state.profile.exclusions, named);
    const last = store.matches.lastAsked(state.profile.id);
    const askedAt = (t: Tender) => last.get(t.publicationNumber)?.evaluatedAt;
    kept.sort((a, b) => byTime(askedAt(a), askedAt(b)));
    return { kept, found: { fetched: open.length, candidates: kept.map((t) => t.publicationNumber), removed } };
  };

  /** Chooses the next step, and saves the facts it chose by in the trace. */
  const choose = (state: AgentStateValue): NextStep => {
    const next = chooseNext(state);
    trace.choice(state.runId, next, {
      notJudged: waiting(state).length,
      unclear: unclear(state).length,
      costUsd: state.costUsd,
      maxCostUsd: state.limits.maxCostUsd,
    });
    return next;
  };

  return new StateGraph(AgentState)
    .addNode('filter', logged(traced, 'filter', (state) => ({ ...look(state, true).found, steps: 1 })))
    .addNode('evaluate', logged(traced, 'evaluate', async (state) => {
      const { kept, found } = look(state);
      const left = waiting({ ...state, ...found });
      const size = left[0] !== undefined && state.alone.includes(left[0]) ? 1 : state.limits.evaluateBatch;
      const next = new Set(left.slice(0, size));
      const batch = kept.filter((t) => next.has(t.publicationNumber));
      if (batch.length === 0) return { ...found, steps: 1 };
      let answer;
      try {
        answer = await withOpinions(state.profile, MAX_OPINIONS, (opinions) => models.evaluate(state.profile, batch, opinions));
      } catch (error) {
        const [first, ...others] = batch.map((t) => t.publicationNumber);
        if (!isRefused(error) || first === undefined) throw error;
        // A refused request costs nothing.
        if (others.length > 0) return { ...found, alone: [first, ...others], steps: 1 };
        // One odd title must not stop every report. But when no tender gets through, it is not the title.
        const inARow = [...state.evaluated].reverse().findIndex((number) => !state.refused.includes(number));
        const allRefused = inARow === -1;
        const isLastNew = left.length === 1 && !store.matches.lastAsked(state.profile.id).has(first);
        if ((allRefused ? state.evaluated.length : inARow) + 1 >= state.limits.evaluateBatch || (allRefused && isLastNew)) throw error;
        return {
          ...found,
          evaluated: [first],
          refused: [first],
          problems: [`evaluate: the provider refused the request about ${first}: ${quote(String(error))}`],
          steps: 1,
        };
      }
      const shown = new Map(batch.map((t) => [t.publicationNumber, fingerprint(shownToEvaluate(t))]));
      const { decisions, problems } = accept(shown, answer.value, 'evaluate');
      return {
        decisions,
        problems: [...problemOf('evaluate', answer), ...problems],
        ...found,
        evaluated: [...shown.keys()],
        costUsd: answer.costUsd,
        steps: 1,
      };
    }))
    .addNode('investigate', logged(traced, 'investigate', async (state) => {
      const number = nextUnclear(state, store);
      if (!number) throw new Error('investigate was reached with no unclear tender');
      const read = { investigated: [number], steps: 1 };
      const details = trace.tool(
        'get_tender_details',
        { publicationNumber: number },
        () => store.tenders.getTenderDetails(number),
        (page) => ({ saved: page !== null }),
      );
      const first = state.decisions[number];
      if (!details) {
        // A page that fails day after day would keep a hesitant rejection undecided for ever, so it stays rejected.
        const settled = first && isHesitantRejection(first) && store.tenders.isPageMissing(number);
        return { ...read, ...(settled ? { decisions: { [number]: { ...first, decidedBy: 'investigate' as const } } } : {}), problems: [`investigate: the page of ${number} was not saved yet`] };
      }
      if (check([details], state, []).kept.length === 0) {
        return { ...read, problems: [`investigate: ${number} cannot be bid on any more, or was already decided`] };
      }
      let answer;
      try {
        answer = await withOpinions(state.profile, MAX_OPINIONS_INVESTIGATE, (opinions) => models.investigate(state.profile, details, opinions));
      } catch (error) {
        if (!isRefused(error)) throw error;
        return { ...read, problems: [`investigate: the provider refused the request about ${number}: ${quote(String(error))}`] };
      }
      const shown = new Map([[number, fingerprint(shownToInvestigate(details))]]);
      const { decisions, problems } = accept(shown, answer.value ? [answer.value] : [], 'investigate');
      const closer = decisions[number];
      // A closer look confirms or rejects a match of the first look. When it cannot tell, or its reason was
      // withheld, the match stands with the reason that the first look gave.
      const keepsMatch = first?.verdict === 'match' && closer?.verdict === 'unclear';
      // A hesitant rejection comes back when the closer look finds a match or cannot tell. A verdict that
      // was turned to unclear because its reason was withheld tells nothing, so the rejection stands.
      const keepsRejection = first?.verdict === 'reject' && closer?.verdict === 'unclear' && answer.problem !== undefined;
      const { score, confidence, reason } = first ?? {};
      return {
        ...read,
        decisions: keepsMatch ? {} : keepsRejection ? { [number]: { ...closer, verdict: 'reject' as const, score, confidence, reason } } : decisions,
        problems: [...problemOf('investigate', answer), ...problems],
        costUsd: answer.costUsd,
      };
    }))
    .addNode('compose_report', logged(traced, 'compose_report', (state) => {
      const decided = current(Object.keys(state.decisions));
      const entries = check(decided, state, []).kept.flatMap((tender) => {
        const decision = state.decisions[tender.publicationNumber];
        if (decision?.verdict === 'match') return [{ tender, decision }];
        if (decision?.verdict !== 'unclear') return [];
        if (decision.decidedBy === 'investigate') return [{ tender, decision }];
        // No later run could look closer either, so a person has to.
        const { publicationNumber } = tender;
        const pageMissing = state.investigated.includes(publicationNumber) && store.tenders.isPageMissing(publicationNumber);
        return pageMissing ? [{ tender, decision, pageMissing }] : [];
      });
      const changed = trace.tool(
        'check_history',
        {},
        () => store.matches.changedSinceReported(state.profile, now()),
        (changes) => ({ changed: changes.map((c) => c.tender.publicationNumber) }),
      );
      // A tender that the person called relevant after a rejection can be a new match too. Show it once.
      const isNew = new Set(entries.map((e) => e.tender.publicationNumber));
      const updates = changed.filter((u) => !isNew.has(u.tender.publicationNumber));
      if (entries.length === 0 && updates.length === 0) return { decided, reported: [], updates, report: null, steps: 1 };
      const reported = entries.map((e) => e.tender.publicationNumber);
      return { decided, reported, updates, report: renderReport(entries, updates), steps: 1 };
    }))
    .addNode('persist', logged(traced, 'persist', (state) => {
      // The step that is running now is not in the state yet.
      const metrics = runMetrics(state);
      const decisions = finalDecisions(state);
      const save = () => store.runs.completeRun({
        runId: state.runId,
        profile: state.profile,
        at: now(),
        tenders: state.decided,
        decisions,
        evaluated: state.evaluated,
        investigated: state.investigated,
        updates: state.updates,
        metrics: { ...metrics, steps: metrics.steps + 1 },
        report: state.report,
      });
      trace.tool('save_match', { saved: decisions.map((d) => d.publicationNumber) }, save, () => ({}));
      return { steps: 1 };
    }))
    .addEdge(START, 'filter')
    .addConditionalEdges('filter', choose, nextSteps)
    .addConditionalEdges('evaluate', choose, nextSteps)
    .addConditionalEdges('investigate', choose, nextSteps)
    .addEdge('compose_report', 'persist')
    .addEdge('persist', END)
    .compile({ checkpointer });
}
