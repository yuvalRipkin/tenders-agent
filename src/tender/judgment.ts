import { z } from 'zod';

/** What a model answers about one tender. */
export const JudgmentSchema = z.object({
  publicationNumber: z.string(),
  verdict: z.enum(['match', 'reject', 'unclear']),
  /** How well the tender fits the profile. */
  score: z.number().int().min(0).max(100),
  confidence: z.number().min(0).max(1),
  reason: z.string().trim().min(1),
});
export type Judgment = z.output<typeof JudgmentSchema>;

export const DecisionSchema = JudgmentSchema.extend({
  decidedBy: z.enum(['evaluate', 'investigate']),
  /** What the model was shown. See `fingerprint`. */
  seen: z.string(),
});
export type Decision = z.output<typeof DecisionSchema>;
