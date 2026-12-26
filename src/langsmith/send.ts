import type { Logger } from '../log.ts';
import type { Store } from '../store/store.ts';
import { toSpans } from './spans.ts';

export interface LangSmithSettings {
  apiKey: string;
  endpoint: string;
  project: string;
  /** Needed for a key of the whole organization, and not for a key of one workspace. */
  workspaceId?: string;
}

const DEFAULT_ENDPOINT = 'https://api.smith.langchain.com';
/** Every region of LangSmith's cloud that we know. A trace goes nowhere else. */
const ENDPOINTS = [DEFAULT_ENDPOINT, ...['eu', 'apac', 'aws'].map((region) => `https://${region}.api.smith.langchain.com`)];

/** Null when LANGSMITH_API_KEY is not set, and then nothing is sent. */
export function langSmithFromEnvironment(env: Record<string, string | undefined> = process.env): LangSmithSettings | null {
  const apiKey = env['LANGSMITH_API_KEY'];
  if (!apiKey) return null;
  const endpoint = env['LANGSMITH_ENDPOINT'] || DEFAULT_ENDPOINT;
  if (!ENDPOINTS.includes(endpoint)) throw new Error(`LANGSMITH_ENDPOINT must be one of ${ENDPOINTS.join(', ')}`);
  const workspaceId = env['LANGSMITH_WORKSPACE_ID'];
  return { apiKey, endpoint, project: env['LANGSMITH_PROJECT'] || 'tenders-agent', ...(workspaceId ? { workspaceId } : {}) };
}

/** A trace that could not be sent is tried again after each later run, for this long. */
const TRY_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;
/** Something is wrong with this one trace, so the others can still go. */
const REFUSED = new Set([400, 413, 422]);
const HINTS: Record<number, string> = {
  401: '. Check LANGSMITH_API_KEY and LANGSMITH_ENDPOINT',
  403: '. A key of the whole organization also needs LANGSMITH_WORKSPACE_ID',
};

export interface SendDeps {
  store: Store;
  settings: LangSmithSettings;
  now: () => Date;
  log: Logger;
  fetch?: typeof fetch;
}

/**
 * Sends the traces of the last week that were not sent yet, from the database. This happens after the
 * work of a run is done and saved, and never throws, so LangSmith cannot slow down or stop a run.
 * Gives how many were sent, and whether one was not.
 */
export async function sendTraces({ store, settings, now, log, fetch: send = fetch }: SendDeps): Promise<{ sent: number; failed: boolean }> {
  const { apiKey, endpoint, project, workspaceId } = settings;
  let sent = 0;
  let failed = false;
  try {
    for (const traced of store.runs.runsToTrace(new Date(now().getTime() - TRY_FOR_MS))) {
      const response = await send(`${endpoint}/runs/batch`, {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...(workspaceId ? { 'x-tenant-id': workspaceId } : {}) },
        body: JSON.stringify({ post: toSpans(traced, project), patch: [] }),
        // A redirect could carry the trace to another place.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (REFUSED.has(response.status)) {
        failed = true;
        log.warn({ runId: traced.run.id, status: response.status }, 'LangSmith refused a trace');
        continue;
      }
      // 409: it has these ids already, because the answer to an earlier try was lost.
      if (!response.ok && response.status !== 409) throw new Error(`LangSmith answered with status ${response.status}${HINTS[response.status] ?? ''}`);
      store.runs.setTraceSent(traced.run.id, traced.events.at(-1)?.id ?? 0, now());
      sent += 1;
      log.info({ runId: traced.run.id }, 'the trace was sent to LangSmith');
    }
    return { sent, failed };
  } catch (err) {
    // The next one would most likely fail too, and could keep a person waiting.
    log.warn({ err }, 'could not send a trace to LangSmith. It stays in the database, and the next run tries again');
    return { sent, failed: true };
  }
}
