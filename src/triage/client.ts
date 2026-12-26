import type { z } from 'zod';
import { mayBeBilled } from '../models/ask.ts';
import { CardSchema, DatesAndPapersSchema, TenderAnswerSchema, type Card, type DatesAndPapers, type TenderAnswer } from '../tender/card.ts';
import { FailureSchema, type CardRequest, type DatesAndPapersRequest, type QuestionRequest } from './contract.ts';

/** Longer than the service works on one request (`MAX_SECONDS` in triage/triage/server.py). */
const TIMEOUT_MS = 295_000;

/** The service answered that it could not do it, or gave no answer that can be used. */
export class TriageError extends Error {
  override readonly name = 'TriageError';
  /** Null when nobody knows, so count the whole budget of the request. */
  readonly costUsd: number | null;

  constructor(message: string, costUsd: number | null, options?: ErrorOptions) {
    super(message, options);
    this.costUsd = costUsd;
  }
}

/** Asks the Python service in triage/, which reads the documents. PAID: it calls models. */
export class TriageClient {
  readonly #url: string;
  readonly #fetch: typeof fetch;

  constructor(url: string, fetchLike: typeof fetch = fetch) {
    this.#url = url;
    this.#fetch = fetchLike;
  }

  card(request: CardRequest): Promise<Card> {
    return this.#ask('card', request, CardSchema);
  }

  question(request: QuestionRequest): Promise<TenderAnswer> {
    return this.#ask('question', request, TenderAnswerSchema);
  }

  datesAndPapers(request: DatesAndPapersRequest): Promise<DatesAndPapers> {
    return this.#ask('dates-and-papers', request, DatesAndPapersSchema);
  }

  async #ask<T>(tool: string, request: object, schema: z.ZodType<T>): Promise<T> {
    let response: Response;
    let body: unknown;
    try {
      response = await this.#fetch(new URL(tool, this.#url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await response.json();
    } catch (error) {
      const isDown = !mayBeBilled(error);
      throw new TriageError(`The triage service at ${this.#url} ${isDown ? 'is not running' : 'gave no answer'}`, isDown ? 0 : null, { cause: error });
    }
    if (!response.ok) {
      const failure = FailureSchema.safeParse(body).data;
      // 422 means that the request has the wrong shape, so nothing was started.
      throw new TriageError(`The triage service failed: ${failure?.error ?? `status ${response.status}`}`, failure?.costUsd ?? (response.status === 422 ? 0 : null));
    }
    const answer = schema.safeParse(body);
    if (!answer.success) throw new TriageError('The triage service answered in the wrong shape', null, { cause: answer.error });
    return answer.data;
  }
}
