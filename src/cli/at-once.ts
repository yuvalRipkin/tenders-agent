/**
 * Works on up to `most` items at the same time. When one fails, no new one is started, the rest are finished,
 * and the first error is thrown.
 */
export async function atOnce<T>(items: readonly T[], most: number, work: (item: T) => Promise<void>): Promise<void> {
  const waiting = [...items];
  const next = async (): Promise<void> => {
    for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) {
      try {
        await work(item);
      } catch (error) {
        waiting.length = 0;
        throw error;
      }
    }
  };
  const failed = (await Promise.allSettled(Array.from({ length: most }, next))).find((end) => end.status === 'rejected');
  if (failed) throw failed.reason;
}
