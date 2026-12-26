import { z } from 'zod';
import { CompanySchema } from '../company.ts';

// What the agent asks the Python service in triage/. The answers are in src/tender/card.ts. The service has the
// same shapes, and tests/triage/contract.test.ts compares them with the schema file it writes.

const DocumentSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Inside the folder of downloaded documents, such as `4000627050/0A1B.pdf`. */
  file: z.string().min(1),
  /** UTC instant. A later document can change a condition of an earlier one. */
  publishedAt: z.string().nullable(),
});
export type TriageDocument = z.output<typeof DocumentSchema>;

export const CardRequestSchema = z.strictObject({
  documents: z.array(DocumentSchema).min(1),
  company: CompanySchema,
  /** Calendar date in Israel. */
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Conditions often count back from it. */
  deadline: z.string().nullable(),
  maxCostUsd: z.number().gt(0),
});
export type CardRequest = z.output<typeof CardRequestSchema>;

export const QuestionRequestSchema = z.strictObject({
  documents: z.array(DocumentSchema).min(1),
  question: z.string().min(1).max(1000),
  maxCostUsd: z.number().gt(0),
});
export type QuestionRequest = z.output<typeof QuestionRequestSchema>;

export const DatesAndPapersRequestSchema = z.strictObject({
  documents: z.array(DocumentSchema).min(1),
  /** The deadline on the official page, as the date and the time in Israel. Periods are counted from it. */
  deadlineDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  deadlineTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
  maxCostUsd: z.number().gt(0),
});
export type DatesAndPapersRequest = z.output<typeof DatesAndPapersRequestSchema>;

/** Sent with an error status. What was spent is known also then. */
export const FailureSchema = z.strictObject({ error: z.string().min(1), costUsd: z.number().min(0) });
