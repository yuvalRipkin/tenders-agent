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

/** A profile of the daily work, with what the person calls it. */
export interface Business {
  /** Shown in messages, and written by the person to switch to it. No model sees it. */
  name: string;
  file: string;
  profile: Profile;
}

/** Each one adds a paid run a day, so a longer list needs a reviewed change. */
export const MOST_BUSINESSES = 5;

const FileSchema = ProfileSchema.extend({ name: z.string().trim().min(2).max(30).regex(/^[\p{L}\p{N} -]+$/u).optional() });

/** Reads a profile from a JSON file, such as `profiles/software.json`. */
export const loadProfile = (file: string): Profile => loadBusiness(file).profile;

/** Reads the profiles of a setting such as `profiles/software.json,profiles/training.json`. */
export function loadBusinesses(setting: string): [Business, ...Business[]] {
  const [first, ...others] = setting.split(',').map((file) => file.trim()).filter(Boolean).map(loadBusiness);
  if (!first) throw new Error('PROFILE names no file');
  const all: [Business, ...Business[]] = [first, ...others];
  if (all.length > MOST_BUSINESSES) throw new Error(`PROFILE may name at most ${MOST_BUSINESSES} files, not ${all.length}`);
  const names = all.flatMap(namesOf);
  const twice = names.find((name, i) => names.indexOf(name) < i);
  if (twice !== undefined) throw new Error(`Two files in PROFILE can both be called "${twice}"`);
  return all;
}

/** What the person can write to mean this business, in small letters. */
export const namesOf = ({ name, profile: { id } }: Business): string[] =>
  [...new Set([name, id, id.replaceAll('-', ' ')].map((text) => text.toLowerCase()))];

/** Null when it is the only one, because then there is nothing to tell apart. */
export function nameAmong(businesses: readonly Business[], profileId: string): string | null {
  const name = businesses.find(({ profile }) => profile.id === profileId)?.name ?? profileId;
  return businesses.every(({ profile }) => profile.id === profileId) ? null : name;
}

function loadBusiness(file: string): Business {
  try {
    const { name, ...profile } = FileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    return { name: name ?? profile.id, file, profile };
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
