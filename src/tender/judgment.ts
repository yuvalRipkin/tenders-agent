import { z } from 'zod';

/** What a model answers about one tender. */
export const JudgmentSchema = z.object({
  publicationNumber: z.string(),
  verdict: z.enum(['match', 'reject', 'unclear']),
  /**
   * How well the tender fits the profile. Models sometimes answer 0.96 where 96 was asked. It is read as 96, and
   * not as 1, because a rejection with a high score still gets a closer look.
   */
  score: z.number().min(0).max(100).transform((score) => Math.round(score > 0 && score < 1 ? score * 100 : score)),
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
