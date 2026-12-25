// The accuracy result that is kept in git next to its sample, and how a stale one is noticed.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { createAgentModels } from '../models/agent-models.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import type { Profile } from '../profile.ts';
import { judgeSample, scorePass, type Labels, type Pass, type SampleTender } from './accuracy.ts';

/** One pass can be lucky, because the model can answer differently each time. */
export const MIN_PASSES = 3;

const count = z.int().min(0);
export const ResultSchema = z.strictObject({
  measuredAt: z.iso.datetime(),
  model: z.string().min(1),
  /** See `measuredSetup`. */
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  passes: z.array(z.strictObject({
    alerts: count,
    relevantAlerts: count,
    relevant: count,
    missed: count,
    unclear: count,
    noAnswer: count,
    top: z.strictObject({ shown: count, relevant: count }),
  })).min(MIN_PASSES),
});
export type Result = z.output<typeof ResultSchema>;

export interface Setup {
  profile: Profile;
  sample: readonly SampleTender[];
  labels: Labels;
  /** Tenders in one request. */
  batch: number;
  /** `openai` when left out, as in `modelFromEnvironment`. */
  provider?: string | undefined;
}

/**
 * Identifies what an evaluation measures: the labels, and the exact requests of one pass. They hold
 * the prompt, the model and its settings, the profile and the tenders. Nothing is sent: the requests
 * are built by the real code and then caught, so a change anywhere on the way is noticed.
 */
export async function measuredSetup({ profile, sample, labels, batch, provider }: Setup): Promise<Pick<Result, 'model' | 'fingerprint'>> {
  const requests: string[] = [];
  const ask = modelFromEnvironment(
    { MODEL_PROVIDER: provider, OPENAI_API_KEY: 'not-used', ANTHROPIC_API_KEY: 'not-used' },
    (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected a request with a text body');
      requests.push(init.body);
      // The answer that stands for "refused, costs nothing", so nothing is asked again.
      return Promise.resolve(Response.json({ error: { message: 'caught' } }, { status: 400 }));
    },
  );
  const real = createAgentModels(ask);
  const { stopped } = await judgeSample({
    profile, sample, batch, passes: 1, onCost: () => {},
    models: {
      evaluate: async (...question) => {
        const before = requests.length;
        await real.evaluate(...question).catch((error: unknown) => {
          if (requests.length !== before + 1) throw error;
        });
        return { value: [], costUsd: 0 };
      },
    },
  });
  if (stopped) throw stopped;
  if (requests[0] === undefined) throw new Error('Code excludes every tender of the sample, so there is nothing to measure');
  const { model } = z.object({ model: z.string() }).parse(JSON.parse(requests[0]));
  const sorted = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  const fingerprint = createHash('sha256').update(JSON.stringify([requests, sorted])).digest('hex').slice(0, 16);
  return { model, fingerprint };
}

export function toResult(measuredAt: string, setup: Pick<Result, 'model' | 'fingerprint'>, passes: readonly Pass[], labels: Labels): Result {
  return ResultSchema.parse({ measuredAt, ...setup, passes: passes.map((pass) => scorePass(pass, labels)) });
}
