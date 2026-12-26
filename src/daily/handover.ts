import type { Logger } from '../log.ts';
import { tryDuty, type Duty } from '../store/run-lock.ts';

const LOOK_AGAIN_MS = 1_000;

export interface HandOverDeps {
  databaseFile: string;
  sleep: (ms: number) => Promise<unknown>;
  log: Pick<Logger, 'info'>;
  handOver: AbortSignal;
}

/**
 * Waits until the container before this one gave up a duty, or stopped. Gives the function that gives it
 * up again, or null when this container has to hand over before it got it.
 */
export async function takeDuty(duty: Duty, { databaseFile, sleep, log, handOver }: HandOverDeps): Promise<(() => void) | null> {
  for (let looks = 0; !handOver.aborted; looks += 1) {
    const release = tryDuty(databaseFile, duty);
    if (release) {
      log.info({ duty }, 'took over');
      return release;
    }
    if (looks === 0) log.info({ duty }, 'waiting for the container before this one');
    await sleep(LOOK_AGAIN_MS);
  }
  return null;
}
