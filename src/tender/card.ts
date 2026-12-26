import { z } from 'zod';

// What the triage of a tender found in its documents. The Python service makes it (triage/triage/contract.py).

/** Where a quote is. The service found it there by code, so it is never the word of a model. */
export const SourceSchema = z.strictObject({
  documentId: z.string().min(1),
  quote: z.string().min(1),
  /** Of a PDF. Null for a Word file, which has no fixed pages. */
  page: z.int().nullable(),
  /** The heading above the quote in a Word file. Null for a PDF. */
  section: z.string().nullable(),
});
export type Source = z.output<typeof SourceSchema>;

const PointSchema = z.strictObject({ text: z.string().min(1), source: SourceSchema });

const ConditionSchema = z.strictObject({
  /** In the words of a model. The quote is what counts. */
  requirement: z.string().min(1),
  source: SourceSchema,
  status: z.enum(['met', 'unmet', 'unknown', 'cancelled']),
  reason: z.string().min(1),
  /** What would settle it, when the company has not given it. */
  missingFact: z.string().nullable(),
  /** What an earlier document said, when `source` is a later one that changed it. */
  replaced: SourceSchema.nullable(),
  /** Where else the documents ask for the same, such as the offer form. */
  alsoAt: z.array(SourceSchema),
  /** Only those that decide were compared with the company. `described`: probably only for the score. */
  group: z.enum(['decides', 'paper', 'described']),
});
export type Condition = z.output<typeof ConditionSchema>;

export const UnreadDocumentSchema = z.strictObject({ documentId: z.string().min(1), reason: z.string().min(1) });

const PageToCheckSchema = z.strictObject({
  documentId: z.string().min(1),
  page: z.int().nullable(),
  section: z.string().nullable(),
  why: z.enum(['no_text', 'picture', 'garbled', 'not_read', 'quote_not_found', 'words_only']),
});
export type PageToCheck = z.output<typeof PageToCheckSchema>;

export const CardSchema = z.strictObject({
  /** Set by code. `go` needs every condition met and every page read. */
  recommendation: z.enum(['go', 'check_first', 'no']),
  conditions: z.array(ConditionSchema),
  /** How offers are scored. */
  criteria: z.array(PointSchema),
  /** The most serious first. */
  risks: z.array(PointSchema),
  /** Changes in later documents that could not be matched to a condition. */
  unmatchedChanges: z.array(PointSchema),
  pagesToCheck: z.array(PageToCheckSchema),
  unreadDocuments: z.array(UnreadDocumentSchema),
  pages: z.int(),
  costUsd: z.number().min(0),
});
export type Card = z.output<typeof CardSchema>;

/** Every date of a tender and every paper to hand in. */
export const DatesAndPapersSchema = z.strictObject({
  /** By date. Those without one come last. */
  dates: z.array(z.strictObject({
    kind: z.enum(['questions', 'answers', 'conference', 'opening', 'submission', 'offer_validity', 'guarantee_validity', 'other']),
    /** In the words of a model. The quote is what counts. */
    text: z.string().min(1),
    source: SourceSchema,
    /** Calendar date in Israel. Null when the documents give only a rule, or a date that code cannot read. */
    date: z.string().nullable(),
    /** `HH:MM` in Israel. */
    time: z.string().nullable(),
    /** The quote gives a period, and code counted it from the deadline of the official page. */
    isCounted: z.boolean(),
    /** `replaced`: the official page or a later document gives another date. `unclear`: they disagree. */
    status: z.enum(['stands', 'replaced', 'unclear']),
    alsoAt: z.array(SourceSchema),
  })),
  papers: z.array(z.strictObject({
    name: z.string().min(1),
    source: SourceSchema,
    /** Handed in with the offer, only when the customer asks, or only by the winner. */
    stage: z.enum(['offer', 'on_request', 'winner']),
    isCancelled: z.boolean(),
    /** What an earlier document said, when `source` is a later one that changed it. */
    replaced: SourceSchema.nullable(),
    alsoAt: z.array(SourceSchema),
  })),
  /** Changes in later documents that could not be matched to a paper, and those of dates that name no new date. */
  unmatchedChanges: z.array(PointSchema),
  pagesToCheck: z.array(PageToCheckSchema),
  unreadDocuments: z.array(UnreadDocumentSchema),
  pages: z.int(),
  costUsd: z.number().min(0),
});
export type DatesAndPapers = z.output<typeof DatesAndPapersSchema>;

export const TenderAnswerSchema = z.strictObject({
  /** Null when the documents do not answer the question. */
  answer: z.string().nullable(),
  sources: z.array(SourceSchema),
  /** Pages that nobody read, such as scans. The answer may be there. */
  pagesToCheck: z.array(PageToCheckSchema),
  unreadDocuments: z.array(UnreadDocumentSchema),
  costUsd: z.number().min(0),
});
export type TenderAnswer = z.output<typeof TenderAnswerSchema>;
