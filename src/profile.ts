import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** The business the agent works for. Everything the agent knows about it is here. */
export const ProfileSchema = z.strictObject({
  /** Names the profile. What was reported is remembered per id. */
  id: z.string().trim().min(1),
  /** What to look for, in free language. */
  goal: z.string().trim().min(1),
  /** What the business does and does not do, in free language. */
  description: z.string().trim().min(1),
  /** Exact words or phrases that rule a tender out when its title contains them. */
  exclusions: z.array(z.string().trim().min(1)).default([]),
});
export type Profile = z.output<typeof ProfileSchema>;

/** Reads a profile from a JSON file, such as `profiles/software.json`. */
export function loadProfile(file: string): Profile {
  try {
    return ProfileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    const reason = error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;
    throw new Error(`Cannot use profile ${file}: ${reason}`, { cause: error });
  }
}

/**
 * Changes when the text that a model judges by changes. Exclusions are left out, because code
 * applies them again in every run.
 */
export function profileVersion({ goal, description }: Pick<Profile, 'goal' | 'description'>): string {
  return createHash('sha256').update(JSON.stringify([goal, description])).digest('hex').slice(0, 16);
}
