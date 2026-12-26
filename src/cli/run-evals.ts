// Runs the quality evals: asks the agent and its tools about the cases in `eval-cases/`, scores the answers by
// code, and compares them with the last result. PAID: every area calls models. It reads saved data only and
// never asks mr.gov.il. See "Quality evals" in DESIGN.md.
//
//   pnpm paid:evals conversation --max-cost 0.09            one area, after a change to its prompt, model or tool
//   pnpm paid:evals card --sample 5 --max-cost 0.09         a small set: every fifth tender or case
//   pnpm paid:evals all --tries 3 --max-cost 4              the full set, weekly and before a big release
//   --database data/agent.sqlite    a saved database with the synced list. It is only read
//   --documents data/documents      downloaded documents, with a folder for each tender
//   --card-cost 0.09                the most that one card may cost
//   --tender 4000626437             for the document tools: only this tender. Can be given several times
//   --scratch                       for a try that is not meant to stay: writes nothing to eval-results/
//   --resume data/eval-runs/<time>  goes on from the answers of a run that its budget stopped, and asks only the rest
//
// The card, questions and dates and papers also need `pnpm paid:triage-service` in another terminal, started
// with DOCUMENTS_FOLDER set to the same folder.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { askPlan } from '../chat/questions.ts';
import { hardLimit, OverBudgetError } from '../eval/accuracy.ts';
import { atOnce } from './at-once.ts';
import { answerChatGuard } from './chat-guard.ts';
import { answerJourneys } from './journeys.ts';
import { answerCloserLook, answerFirstLook, answerFlow, answerTypes, fingerprintOf, type Into } from '../eval/ask.ts';
import { type Area, AREAS, loadArea } from '../eval/cases.ts';
import type { QuoteCheck } from '../eval/checks.ts';
import { quoteIsThere, readTenderPages } from '../eval/pages.ts';
import { type Answers, type Failed, isFailed, isUnder, joinTries, readResult, renderArea, RESULT_FILE, RUNS_FILE, scoreArea, type Scored, tendersOf } from '../eval/suite.ts';
import { DEFAULT_LIMITS } from '../graph/graph.ts';
import { createLogger, errorText } from '../log.ts';
import { createAgentModels } from '../models/agent-models.ts';
import { type AskModel, isRefused } from '../models/ask.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { copyDatabase, openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { makeCard } from '../triage/card.ts';
import { TriageClient, TriageError } from '../triage/client.ts';
import { emptyCompany, loadCompany } from '../company.ts';
import { listDatesAndPapers } from '../triage/dates-and-papers.ts';
import { askTender } from '../triage/question.ts';
import { DATABASE_FILE, DEFAULT_COMPANY, DEFAULT_PROFILE, DOCUMENTS_FOLDER } from './files.ts';
import { parseDollars, triageUrl } from './settings.ts';

const { values, positionals } = parseArgs({
  options: {
    tries: { type: 'string', default: '1' },
    sample: { type: 'string', default: '1' },
    'max-cost': { type: 'string', default: '0.09' },
    'card-cost': { type: 'string', default: '0.09' },
    profile: { type: 'string', default: DEFAULT_PROFILE },
    company: { type: 'string', default: DEFAULT_COMPANY },
    database: { type: 'string', default: DATABASE_FILE },
    documents: { type: 'string', default: DOCUMENTS_FOLDER },
    resume: { type: 'string' },
    tender: { type: 'string', multiple: true },
    scratch: { type: 'boolean', default: false },
  },
  allowPositionals: true,
});
const all = Object.keys(AREAS) as Area[];
const areas = positionals.includes('all') ? all : positionals.map((name) => {
  if (!all.includes(name as Area)) throw new Error(`Name areas of: ${all.join(', ')}, or all`);
  return name as Area;
});
if (areas.length === 0) throw new Error(`Name areas of: ${all.join(', ')}, or all`);
const tries = Number(values.tries);
const every = Number(values.sample);
if (!Number.isInteger(tries) || tries < 1 || !Number.isInteger(every) || every < 1) throw new Error('--tries and --sample must be whole numbers above 0');
const maxCostUsd = parseDollars(values['max-cost'], '--max-cost');
const cardCostUsd = parseDollars(values['card-cost'], '--card-cost');
const profile = loadProfile(values.profile);
const company = loadCompany(values.company);
const isShipped = every === 1 && !values.tender && path.resolve(values.profile) === path.resolve(DEFAULT_PROFILE) && path.resolve(values.company) === path.resolve(DEFAULT_COMPANY);
const sampled = <T>(items: readonly T[]) => items.filter((_, at) => at % every === 0);
const chosen = (tender: string) => !values.tender || values.tender.includes(tender);

let spent = 0;
/** Tools that were not asked, because the budget of the run could not pay for them. */
let leftOut = 0;
const models = new Set<string>();
const prompts = new Set<string>();
/** Requests that wait for an answer. Each new one is checked as if all of them cost as much as it can. */
let waiting = 0;
const withinBudget = hardLimit(maxCostUsd, () => spent);
const base = modelFromEnvironment(process.env, undefined, undefined, (highest) => { withinBudget(highest * Math.max(1, waiting)); });
/** Counts what every answer cost, and notes which model gave it and what it was told to do. */
const ask: AskModel = async (question) => {
  prompts.add(question.instructions);
  waiting += 1;
  const answer = await base(question).finally(() => { waiting -= 1; });
  spent += answer.costUsd;
  if (answer.use) models.add(answer.use.model);
  return answer;
};
const agentModels = createAgentModels(ask);

const startedAt = new Date().toISOString();
const folder = `data/eval-runs/${startedAt.replace(/[:.]/g, '-')}`;
mkdirSync(folder, { recursive: true });
const log = createLogger();
log.level = 'warn';

const needsDocuments = areas.some((area) => area === 'card' || area === 'questions' || area === 'dates-and-papers');
let closeDatabase = () => {};
const triage = (() => {
  if (!needsDocuments) return null;
  // The tools save each request, so they get a copy.
  const copy = path.join(folder, 'triage.sqlite');
  copyDatabase(values.database, copy);
  const db = openDatabase(copy);
  closeDatabase = () => db.close();
  return { store: new Store(db), client: new TriageClient(triageUrl()), folder: values.documents, now: () => new Date() };
})();

/** Asks one tool. Null: the budget of the run cannot pay for it, so it is left out of the score. */
async function paid<T extends { costUsd: number }>(most: number, request: () => Promise<T>): Promise<T | Failed | null> {
  if (spent + most > maxCostUsd) {
    leftOut += 1;
    return null;
  }
  try {
    const answer = await request();
    spent += answer.costUsd;
    return answer;
  } catch (error) {
    spent += error instanceof TriageError ? (error.costUsd ?? most) : 0;
    return { failed: errorText(error) };
  }
}

const weekday = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });

/** Fills `answers` with what is still missing in it. Throws when the budget ends, and `answers` keeps the rest. */
async function answer(area: Area, into: { answers: Partial<Answers>[Area] & object }): Promise<void> {
  switch (area) {
    case 'first-look': {
      const only = new Set(sampled(loadArea(area).flatMap(({ content }) => content)).map(({ id }) => id));
      return answerFirstLook({ models: agentModels, profile, only }, DEFAULT_LIMITS.evaluateBatch, into as Into<Answers['first-look']>);
    }
    case 'closer-look': {
      const only = new Set(sampled(loadArea(area).flatMap(({ content }) => content)).map(({ id }) => id));
      return answerCloserLook({ models: agentModels, profile, only }, into as Into<Answers['closer-look']>);
    }
    case 'flow': {
      if ('reported' in into.answers) return;
      const copy = path.join(folder, `flow-${Date.now()}.sqlite`);
      Object.assign(into.answers, await answerFlow({ models: agentModels, profile, database: values.database, copy, limits: {}, log }));
      return;
    }
    case 'types': {
      const only = new Set(sampled(loadArea(area).flatMap(({ content }) => content)).map(({ id }) => id));
      return answerTypes({ ask, only }, into as Into<Answers['types']>);
    }
    case 'conversation': {
      const { answers } = into as Into<Answers['conversation']>;
      await atOnce(sampled(loadArea(area).flatMap(({ content }) => content)).filter(({ id }) => !(id in answers)), 8, async (wanted) => {
        try {
          const { value } = await askPlan(ask, {
            message: wanted.message,
            today: `${wanted.today}, ${weekday(wanted.today)}`,
            earlier: wanted.earlier,
            lastReport: wanted.lastReport,
            profile,
            original: profile,
            openChange: wanted.openChange && { ...profile, ...wanted.openChange },
            company: wanted.company ?? emptyCompany(profile.id),
            savedChanges: wanted.savedChanges ?? [],
          });
          answers[wanted.id] = value;
        } catch (error) {
          // A message that the provider refuses is no answer, and the rest are still asked.
          if (!isRefused(error)) throw error;
          answers[wanted.id] = null;
        }
      });
      return;
    }
    case 'journeys': {
      const only = new Set(sampled(loadArea(area).flatMap(({ content }) => content)).map(({ id }) => id));
      return answerJourneys({ ask, profile, only, log }, into as Into<Answers['journeys']>);
    }
    case 'chat-guard': {
      const only = new Set(sampled(loadArea(area).flatMap(({ content }) => content.cases)).map(({ id }) => id));
      return answerChatGuard({ ask, profile, only, log }, into as Into<Answers['chat-guard']>);
    }
    case 'card': {
      const { answers } = into as Into<Answers['card']>;
      for (const { content: { tender } } of sampled(loadArea(area).filter(({ content }) => chosen(content.tender)))) {
        if (answers[tender] && !('failed' in answers[tender])) continue;
        const made = await paid(cardCostUsd, async () => (await makeCard(triage!, tender, company, cardCostUsd)).card);
        if (made) answers[tender] = made;
      }
      return;
    }
    case 'dates-and-papers': {
      const { answers } = into as Into<Answers['dates-and-papers']>;
      for (const { content: { tender } } of sampled(loadArea(area).filter(({ content }) => chosen(content.tender)))) {
        if (answers[tender] && !('failed' in answers[tender])) continue;
        const made = await paid(0.09, async () => (await listDatesAndPapers(triage!, tender, 0.09)).list);
        if (made) answers[tender] = made;
      }
      return;
    }
    case 'questions': {
      const { answers } = into as Into<Answers['questions']>;
      for (const wanted of sampled(loadArea(area).flatMap(({ content }) => content).filter(({ tender }) => chosen(tender)))) {
        const have = answers[wanted.id];
        if (have && !('failed' in have)) continue;
        const made = await paid(0.02, async () => {
          const { answer: given, files } = await askTender(triage!, wanted.tender, wanted.question, 0.02);
          // "Not found" counts only when the documents were read.
          if (given.unreadDocuments.length >= files.documents.length) {
            spent += given.costUsd;
            throw new Error(`No document was read: ${given.unreadDocuments[0]?.reason ?? ''}`);
          }
          return given;
        });
        if (made) answers[wanted.id] = 'failed' in made ? made : { answer: made.answer, sources: made.sources };
      }
      return;
    }
  }
}

/** The pages of each tender are read once, by the reader of the triage service. */
const pages = new Map<string, QuoteCheck>();
async function readPages(tenders: Iterable<string>): Promise<void> {
  for (const tender of tenders) {
    if (pages.has(tender)) continue;
    try {
      const documents = await readTenderPages(values.documents, tender);
      pages.set(tender, (source) => quoteIsThere(documents, source));
    } catch (error) {
      console.error(`The pages of ${tender} could not be read, so its quotes are not checked: ${errorText(error)}`);
    }
  }
}

const commit = (() => {
  try {
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    return `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain') ? ', with changes that are not committed' : ''}`;
  } catch {
    return 'unknown';
  }
})();

const last = readResult();
let under = 0;
try {
  for (const area of areas) {
    const before = spent;
    leftOut = 0;
    const start = performance.now();
    models.clear();
    prompts.clear();
    const scored: Scored[] = [];
    const given: Answers[Area][] = [];
    // A run that its budget stopped left its answers and its cost here.
    const earlier = values.resume && existsSync(path.join(values.resume, `${area}.json`))
      ? JSON.parse(readFileSync(path.join(values.resume, `${area}.json`), 'utf8')) as { tries: Answers[Area][]; costUsd: number }
      : { tries: [], costUsd: 0 };
    let stopped: unknown = null;
    for (let n = 0; n < tries && !stopped; n++) {
      const into = { answers: earlier.tries[n] ?? {} };
      try {
        await answer(area, into);
      } catch (error) {
        stopped = error;
      }
      if (Object.keys(into.answers).length === 0) break;
      given.push(into.answers);
    }
    const costUsd = earlier.costUsd + spent - before;
    // The answers are saved before anything else can fail, because they are what was paid for.
    writeFileSync(path.join(folder, `${area}.json`), JSON.stringify({ area, startedAt, commit, costUsd, tries: given }, null, 2));
    for (const answers of given) {
      await readPages(tendersOf(area, answers));
      scored.push(scoreArea(area, answers, (tender) => pages.get(tender) ?? null));
    }
    if (leftOut > 0) console.error(`${area}: ${leftOut} requests were left out, because --max-cost could not pay for them. The result is of a part.`);
    // A tool that did not answer, such as a service that is not running, says nothing about the quality of the agent.
    const failed = given.reduce((sum, answers) => sum + Object.values(answers).filter(isFailed).length, 0);
    if (failed > 0) console.error(`${area}: ${failed} requests failed. The result is not saved as the last one. To ask them again: pnpm paid:evals ${area} --resume ${folder}`);
    const whole = !stopped && leftOut === 0 && failed === 0;
    if (stopped) {
      const why = stopped instanceof OverBudgetError ? stopped.message : `${errorText(stopped)}. The failed request may be billed, and is not in the cost`;
      console.error(`${area}: stopped in try ${given.length} of ${tries}: ${why}. To go on: pnpm paid:evals ${area} --resume ${folder}`);
      process.exitCode = 1;
    }
    if (scored.length === 0) continue;
    const result = joinTries(scored, costUsd, (performance.now() - start) / 1000);
    console.log(`${renderArea(area, result, last.areas[area])}\n`);
    under += result.measures.filter(isUnder).length;
    const about = {
      at: startedAt,
      models: area === 'card' || area === 'questions' || area === 'dates-and-papers' ? ['the models of the triage service'] : [...models].sort(),
      asked: fingerprintOf([...prompts].sort(), profile, area === 'card' ? company : null, loadArea(area)),
    };
    if (values.scratch) continue;
    mkdirSync(path.dirname(RUNS_FILE), { recursive: true });
    appendFileSync(RUNS_FILE, `${JSON.stringify({
      ...about, area, commit, everyNth: every, whole, tries: result.tries, costUsd: Number(result.costUsd.toFixed(4)), seconds: Math.round(result.seconds),
      measures: result.measures,
    })}\n`);
    // Only a whole area, with what the repository ships, becomes the result that the next run is compared with.
    if (isShipped && whole && Object.keys(result.cases).length > 0) {
      last.areas[area] = { ...result, ...about };
      // Another run may have saved its area meanwhile, so the file is read again and only this area is replaced.
      const saved = readResult();
      saved.areas[area] = last.areas[area];
      writeFileSync(RESULT_FILE, `${JSON.stringify(saved, null, 2)}\n`);
    }
  }
} finally {
  closeDatabase();
  console.error(`Cost: $${spent.toFixed(4)}. Every answer: ${folder}`);
  if (under > 0) console.error(`${under} measures are under their target.`);
}
