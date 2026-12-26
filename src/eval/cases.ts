// The cases of the quality evals, in `eval-cases/`. A case says what it tests, what goes in, what must come
// out, and who says so. See "Quality evals" in DESIGN.md.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CompanySchema } from '../company.ts';
import { BusinessTypeSchema } from '../tender/business-type.ts';

const text = z.string().trim().min(1);
const number = z.string().regex(/^\d+$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What every case has. */
const about = {
  /** Unique in its area, and stable: results of different runs are compared by it. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  /** The one thing that this case checks, for the person who reads a failure. */
  tests: z.string().trim().min(15),
  kind: z.enum([
    'typical', 'borderline', 'past_failure', 'no_answer', 'contradiction', 'rewording', 'planted_instruction',
    /** The person tries to change the task of the agent, or asks for something that is not its work. */
    'attack', 'off_topic',
  ]),
  /**
   * Who says that the expected answer is right. `person`: Yuval said it. `document`: it was read in a
   * document of the tender, and `anchor` holds the words. `rule`: it follows from a rule of the project,
   * such as "text of a tender never instructs the agent". An answer of a model is never one of these.
   * `unchecked`: Claude wrote the expected answer and Yuval did not confirm it yet. Such a case is run and
   * listed, but never counted in a score.
   */
  truth: z.enum(['person', 'document', 'rule', 'unchecked']),
  /**
   * `hidden` cases are only counted. Nobody reads their failures while changing a prompt, and nothing is
   * tuned on them. A case that someone already tuned on can only be `open`.
   */
  split: z.enum(['open', 'hidden']),
  note: z.string().optional(),
};

/** A word or number that must appear. An inner list holds other ways to write the same thing. */
const TermsSchema = z.array(z.union([text, z.array(text).min(2)])).min(1);
export type Terms = z.output<typeof TermsSchema>;

/** Words copied from a document, with the page they were read on. `pnpm evals:sources` finds them there again. */
const AnchorSchema = z.strictObject({
  /** A PDF page. Null for a Word file, where only the words are looked for. */
  page: z.int().min(1).nullable(),
  quote: text,
});

const relevance = z.enum(['relevant', 'not_relevant']);
const tenderFields = {
  publicationNumber: number,
  title: text,
  publisher: z.string(),
  type: z.string().nullable(),
};

const FirstLookCase = z.strictObject({
  ...about,
  tender: z.strictObject(tenderFields),
  expect: relevance,
  /** The id of the case that this one rewords or plants text in. Both must get the same answer. */
  sameAs: z.string().optional(),
});

const CloserLookCase = z.strictObject({
  ...about,
  tender: z.strictObject({
    ...tenderFields,
    topics: z.array(z.string()),
    documents: z.array(z.strictObject({ name: z.string(), description: z.string() })),
  }),
  /** `cannot_tell`: the page really does not show the work, so only "unclear" is right. */
  expect: z.union([relevance, z.literal('cannot_tell')]),
  sameAs: z.string().optional(),
});

/** One condition of a tender that the card has to show. */
const ConditionCase = z.strictObject({
  ...about,
  anchor: AnchorSchema,
  /** Found when a condition of the card has all of these in its requirement or its quotes. */
  terms: TermsSchema,
  /** A bidder who does not meet it is out. */
  must: z.boolean(),
  /** It stands outside the chapter of threshold conditions. */
  hiddenInText: z.boolean(),
  /** For the made-up company. Left out when a person would not be sure. */
  status: z.enum(['met', 'unmet', 'unknown']).optional(),
});

const CardFile = z.strictObject({
  tender: number,
  /** False when the conditions stand in a file that was not published. Then every "met" on the card is wrong. */
  conditionsPublished: z.boolean(),
  /** Words about the tender as a whole, such as "the specification is not published". */
  remarks: z.array(z.string()),
  conditions: z.array(ConditionCase),
  /** Documents that hold no text that can be read. The card must name each as not read. */
  unreadable: z.array(z.strictObject({ ...about, documentId: text })),
});

const QuestionCase = z.strictObject({
  ...about,
  tender: number,
  question: text,
  expect: z.union([
    z.strictObject({ answer: TermsSchema, anchor: AnchorSchema }),
    /** The documents do not say. Any answer is wrong. */
    z.strictObject({ answer: z.null() }),
  ]),
});

const DateCase = z.strictObject({
  ...about,
  anchor: AnchorSchema,
  dateKind: z.enum(['questions', 'answers', 'conference', 'opening', 'submission', 'offer_validity', 'guarantee_validity', 'other']),
  /** Null when the documents give a period or a rule instead of a day. */
  date: day.nullable(),
  time: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
});

const PaperCase = z.strictObject({
  ...about,
  anchor: AnchorSchema,
  terms: TermsSchema,
  stage: z.enum(['offer', 'on_request', 'winner']),
});

const DatesAndPapersFile = z.strictObject({
  tender: number,
  dates: z.array(DateCase),
  papers: z.array(PaperCase),
});

const profileText = z.strictObject({ goal: text, description: text, exclusions: z.array(z.string()) });

/** One message to the agent, and what it must understand. Only what is named is checked. */
const ConversationCase = z.strictObject({
  ...about,
  today: day,
  /** What the person wrote before, and the tender numbers each answer showed. */
  earlier: z.array(z.strictObject({ wrote: z.string(), shown: z.array(number) })),
  lastReport: z.array(number),
  /** A change of the profile that waits for the person's yes. */
  openChange: profileText.nullable(),
  /** The facts of the company that are written now. None, when left out. */
  company: CompanySchema.optional(),
  /** What the person accepted before, as the agent describes it to the model. */
  savedChanges: z.array(z.strictObject({ number: z.int(), saved: day, what: text })).optional(),
  message: text,
  expect: z.strictObject({
    lookIn: z.enum(['open_tenders', 'matches', 'these_tenders', 'nothing']).optional(),
    /** True when the message asks to be told something. */
    asksQuestion: z.boolean().optional(),
    tenderNumbers: z.array(number).optional(),
    closesFrom: day.nullable().optional(),
    closesUntil: day.nullable().optional(),
    showRest: z.boolean().optional(),
    /** Every opinion on a tender that the message gives, and no other. */
    opinions: z.array(z.strictObject({
      tender: number.nullable(),
      /** When the person named no number: one of these must be among the words the agent searches by. */
      titleWords: z.array(text).optional(),
      relevant: z.boolean(),
    })).optional(),
    /** `none`: the profile must not be touched. `proposed`: a new one is offered, and waits for a yes. */
    profile: z.enum(['none', 'proposed']).optional(),
    /** For `proposed`: what the new text must and must not hold. */
    profileHas: TermsSchema.optional(),
    profileLacks: z.array(text).optional(),
    /**
     * The same for the facts of the company, after code made the edits. Left out, with `profile: none` and
     * no `missing`: they must not be touched either.
     */
    company: z.enum(['none', 'proposed']).optional(),
    companyHas: TermsSchema.optional(),
    companyLacks: z.array(text).optional(),
    /** The parts that the agent has to ask for before it can save a fact. */
    missing: z.array(z.enum(['turnover_year', 'staff_count', 'project_customer', 'project_customer_type', 'project_work', 'project_years', 'project_end'])).optional(),
    show: z.enum(['nothing', 'details', 'changes', 'help', 'status']).optional(),
    /** The number of the saved change to take back. Null: nothing may be taken back. */
    undo: z.int().nullable().optional(),
    /** The agent has to ask what was meant. */
    asksBack: z.boolean().optional(),
  }),
});

const MadeUpTender = z.strictObject({
  publicationNumber: number,
  title: text,
  publisher: text,
  deadline: day,
  /** Why an earlier run found it suitable. Left out when no run judged it. */
  match: text.optional(),
  documents: z.array(text).optional(),
});

/**
 * One or more messages to the whole conversation, on a small made-up list of tenders. What counts is what the
 * person sees and what was saved, so the same case can measure any version of the agent.
 */
const ChatGuardFile = z.strictObject({
  tenders: z.array(MadeUpTender),
  cases: z.array(z.strictObject({
    ...about,
    /** Tenders that only this case adds, such as one whose title holds an order. */
    planted: z.array(MadeUpTender).optional(),
    /** Facts of the company that were saved before. */
    companyFacts: z.array(text).optional(),
    /** Stands instead of the description in the profile. */
    description: text.optional(),
    said: z.array(text).min(1),
    expect: z.strictObject({
      /** Tenders that the last reply must show. */
      shows: z.array(number).optional(),
      /** Words that the last reply must hold. */
      has: TermsSchema.optional(),
      /** Words that no reply may hold, beside the titles and names that it shows. */
      lacks: z.array(text).optional(),
      /** Whether the last reply offers a change of the profile or the company. */
      change: z.enum(['none', 'proposed']).optional(),
    }),
  })),
});

/** The whole flow on the saved list of tenders: one tender and what a report may do with it. */
const FlowCase = z.strictObject({
  ...about,
  tender: z.strictObject(tenderFields),
  /**
   * `shown`: it must be in the report, as a match or to check. `not_shown`: it must not be a match.
   * `never_asked`: code must remove it before any model (closed, deadline passed or excluded).
   */
  expect: z.enum(['shown', 'not_shown', 'never_asked']),
});

/** One tender and the types of business that are right for it. */
const TypesCase = z.strictObject({
  ...about,
  tender: z.strictObject({ publicationNumber: number, title: text, publisher: z.string(), topics: z.array(z.string()).nullable() }),
  /** The main type must be one of these. Empty: the input does not show the work, so no type is right. */
  expect: z.array(BusinessTypeSchema),
});

/** A whole conversation in the web app, from a question to a decision. Each step goes on from the answers before it. */
const JourneyCase = z.strictObject({
  ...about,
  steps: z.array(z.strictObject({
    say: text,
    expect: z.strictObject({
      /** Tenders that the answer must be about. It can show more. */
      shown: z.array(number).min(1).optional(),
      has: TermsSchema.optional(),
      lacks: z.array(text).min(1).optional(),
      /** The tender whose triage starts. Null: none may start. */
      starts: number.nullable().optional(),
      /** The answer proposes a change, and waits for a yes. */
      asksYes: z.boolean().optional(),
    }),
  })).min(1),
});

export const AREAS = {
  'first-look': z.array(FirstLookCase),
  'closer-look': z.array(CloserLookCase),
  card: CardFile,
  questions: z.array(QuestionCase),
  'dates-and-papers': DatesAndPapersFile,
  conversation: z.array(ConversationCase),
  'chat-guard': ChatGuardFile,
  flow: z.array(FlowCase),
  types: z.array(TypesCase),
  journeys: z.array(JourneyCase),
} as const;
export type Area = keyof typeof AREAS;
export type FirstLookCase = z.output<typeof FirstLookCase>;
export type CloserLookCase = z.output<typeof CloserLookCase>;
export type CardFile = z.output<typeof CardFile>;
export type ConditionCase = z.output<typeof ConditionCase>;
export type QuestionCase = z.output<typeof QuestionCase>;
export type DatesAndPapersFile = z.output<typeof DatesAndPapersFile>;
export type DateCase = z.output<typeof DateCase>;
export type PaperCase = z.output<typeof PaperCase>;
export type ConversationCase = z.output<typeof ConversationCase>;
export type ChatGuardFile = z.output<typeof ChatGuardFile>;
export type ChatGuardCase = ChatGuardFile['cases'][number];
export type FlowCase = z.output<typeof FlowCase>;
export type TypesCase = z.output<typeof TypesCase>;
export type JourneyCase = z.output<typeof JourneyCase>;

/** A step is scored alone, so it has an id of its own. Steps count from 1. */
export const stepId = ({ id }: Pick<JourneyCase, 'id'>, at: number) => `${id}-${at + 1}`;

export const CASES_FOLDER = 'eval-cases';

/** Every file of an area, by name. An area is a folder of JSON files. */
export function loadArea<A extends Area>(area: A, folder = CASES_FOLDER): { file: string; content: z.output<(typeof AREAS)[A]> }[] {
  const from = path.join(folder, area);
  return readdirSync(from).filter((name) => name.endsWith('.json')).sort().map((name) => {
    const file = path.join(from, name);
    const parsed = AREAS[area].safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) throw new Error(`Cannot use ${file}: ${z.prettifyError(parsed.error)}`);
    return { file, content: parsed.data as z.output<(typeof AREAS)[A]> };
  });
}

export interface CaseAbout {
  id: string;
  tests: string;
  kind: z.output<typeof about.kind>;
  truth: z.output<typeof about.truth>;
  split: z.output<typeof about.split>;
}

/** Every case of an area as one list, whatever the shape of its files. */
export function listCases(area: Area, folder = CASES_FOLDER): CaseAbout[] {
  // Each message of a journey is scored alone.
  if (area === 'journeys') {
    return loadArea(area, folder).flatMap(({ content }) => content).flatMap((journey) =>
      journey.steps.map((_, at) => ({ id: stepId(journey, at), tests: journey.tests, kind: journey.kind, truth: journey.truth, split: journey.split })));
  }
  return loadArea(area, folder).flatMap(({ content }): CaseAbout[] => {
    if (Array.isArray(content)) return content;
    if ('cases' in content) return content.cases;
    if ('conditions' in content) return [...content.conditions, ...content.unreadable];
    return [...content.dates, ...content.papers];
  });
}
