import { Command, END, interrupt, START, StateGraph, StateSchema, type BaseCheckpointSaver } from '@langchain/langgraph';
import { z } from 'zod';
import { renderResult } from '../graph/report.ts';
import { deliveryThread, KEEP_FINISHED_MS, refuseTracing } from '../graph/run.ts';
import type { Logger } from '../log.ts';
import { nameAmong, type Business } from '../profile.ts';
import type { Store } from '../store/store.ts';
import { plain } from '../text.ts';
import { BETWEEN_MESSAGES_MS, type TelegramBot, type Update } from './bot.ts';
import { readyNotice, toMessages } from './text.ts';

/** An older report is not announced, for example when Telegram is set up later. */
const ANNOUNCE_WITHIN_MS = 2 * 24 * 60 * 60_000;

const DeliveryState = new StateSchema({
  runId: z.string(),
  notice: z.string(),
  /** The report as it will be sent. Saved here, so that what was approved is what goes out. */
  messages: z.array(z.string()),
  sent: z.number().default(0),
});

export interface DeliveryDeps {
  bot: TelegramBot;
  store: Store;
  /** Those of the daily work. A message names its business when there are several. */
  businesses: readonly Business[];
  checkpointer: BaseCheckpointSaver;
  now: () => Date;
  sleep: (ms: number) => Promise<unknown>;
  log: Logger;
}

/**
 * `approve` stops the graph until a person answers, and only a yes leads to `send`. The answer itself
 * is in the database, saved before the graph goes on. LangGraph keeps the first value it was resumed
 * with, also when saving the next step failed, so that value alone cannot tell what the last word was. `send` takes one
 * message at a time and each step is saved, so a crash or a failure goes on with the first message
 * that was not saved as sent.
 */
function buildDelivery({ bot, store, sleep }: DeliveryDeps, checkpointer: BaseCheckpointSaver) {
  return new StateGraph(DeliveryState)
    .addNode('announce', async ({ runId, notice }) => {
      await bot.send(notice, [
        { text: 'לשלוח', data: `send:${runId}` },
        { text: 'לא לשלוח', data: `skip:${runId}` },
      ]);
      return {};
    })
    // It starts again from its first line when the answer arrives, so it must do nothing else.
    .addNode('approve', () => {
      interrupt('send the report?');
      return {};
    })
    .addNode('send', async ({ runId, messages, sent }) => {
      const message = messages[sent];
      if (store.runs.reportAnswer(runId) !== true || message === undefined) throw new Error('Nothing approved to send');
      if (sent > 0) await sleep(BETWEEN_MESSAGES_MS);
      await bot.send(message);
      return { sent: sent + 1 };
    })
    .addEdge(START, 'announce')
    .addEdge('announce', 'approve')
    .addConditionalEdges('approve', ({ runId }) => (store.runs.reportAnswer(runId) === true ? 'send' : END), ['send', END])
    .addConditionalEdges('send', ({ messages, sent }) => (sent < messages.length ? 'send' : END), ['send', END])
    .compile({ checkpointer });
}

/** Announces each new report, and sends it after a person approved it. */
export class ReportDelivery {
  readonly #deps: DeliveryDeps;
  readonly #onApproved: (profileId: string) => void;
  readonly #graph: ReturnType<typeof buildDelivery>;

  /** `onApproved` gets the profile of a report that the person approves. It can be called again when saving fails. */
  constructor(deps: DeliveryDeps, onApproved: (profileId: string) => void = () => {}) {
    refuseTracing();
    this.#onApproved = onApproved;
    this.#deps = deps;
    this.#graph = buildDelivery(deps, deps.checkpointer);
  }

  /** Announces new reports, and goes on with deliveries that failed or were stopped. */
  async advance(): Promise<void> {
    const { store, businesses, now, log } = this.#deps;
    const announceSince = new Date(now().getTime() - ANNOUNCE_WITHIN_MS).toISOString();
    for (const run of store.runs.runsToReport(new Date(now().getTime() - KEEP_FINISHED_MS))) {
      try {
        const saved = await this.#read(run.id);
        if (!saved.exists) {
          if (run.finishedAt < announceSince) continue;
          const name = nameAmong(businesses, run.profileId);
          const result = renderResult(run, run.metrics ?? {}, store.tenders.lastSyncBefore(run.finishedAt));
          await this.#invoke(run.id, {
            runId: run.id,
            notice: readyNotice(run.report?.match(/^### /gm)?.length ?? 0, name),
            messages: toMessages(name ? `## ${plain(name)}\n\n${result}` : result),
          });
          log.info({ runId: run.id }, 'asked for approval to send the report');
        } else if (saved.unfinished && !(saved.waits && store.runs.reportAnswer(run.id) === null)) {
          await this.#continue(run.id, saved.waits);
        }
      } catch (err) {
        // One report must not hold up the others. The next call tries again.
        log.warn({ runId: run.id, err }, 'could not deliver a report');
      }
    }
  }

  /**
   * Handles a press on a button of `announce`. Anything else is ignored. Throws only when the answer
   * could not be saved. When sending fails, `advance` goes on with it.
   */
  async press({ callback_query: query }: Update): Promise<void> {
    const { bot, store, now, log } = this.#deps;
    const [, answer, runId] = /^(send|skip):(.+)$/.exec(query?.data ?? '') ?? [];
    // Only the chat that got the question may answer it.
    if (!query?.message || query.message.chat.id !== bot.chatId || !runId) return;
    const saved = await this.#read(runId);
    const isNew = saved.exists && store.runs.reportAnswer(runId) === null;
    const approved = answer === 'send';
    if (isNew) {
      const profileId = store.runs.getRun(runId)?.profileId;
      // Before the answer is saved, because a press that failed is handled again only until then.
      if (approved && profileId !== undefined) this.#onApproved(profileId);
      store.runs.saveReportAnswer(runId, approved, now());
      log.info({ runId, approved }, 'the report was answered');
    }
    // Telegram refuses this for an old press. The message must still show the answer.
    await bot.answerPress(query.id, isNew ? 'התקבל' : saved.exists ? 'כבר טופל' : 'הדוח כבר לא זמין לשליחה')
      .catch((err: unknown) => log.debug({ runId, err }, 'could not answer a press'));
    try {
      if (isNew) {
        const result = approved ? 'אושר לשליחה.' : 'לא יישלח.';
        await bot.edit(query.message.message_id, `${saved.notice}\n\n${result}`);
      }
    } catch (err) {
      log.warn({ runId, err }, 'could not show that the answer arrived');
    }
    if (!isNew) return;
    try {
      await this.#continue(runId, saved.waits);
    } catch (err) {
      log.warn({ runId, err }, 'could not deliver a report');
    }
  }

  async #continue(runId: string, waits: boolean): Promise<void> {
    await this.#invoke(runId, waits ? new Command<unknown, typeof DeliveryState.Update, never>({ resume: true }) : null);
    if (this.#deps.store.runs.reportAnswer(runId)) this.#deps.log.info({ runId }, 'report sent');
  }

  async #read(runId: string) {
    const saved = await this.#graph.getState({ configurable: { thread_id: deliveryThread(runId) } });
    const { next, tasks } = saved;
    const { notice } = saved.values as Partial<typeof DeliveryState.State>;
    return {
      exists: next.length > 0 || notice !== undefined,
      // `next` is empty when a step ended and saving its end failed. The step is then still in `tasks`.
      unfinished: next.length > 0 || tasks.length > 0,
      waits: tasks.some((task) => task.interrupts.length > 0),
      notice,
    };
  }

  async #invoke(
    runId: string,
    input: { runId: string; notice: string; messages: string[] } | Command<unknown, typeof DeliveryState.Update, never> | null,
  ): Promise<void> {
    await this.#graph.invoke(input, {
      configurable: { thread_id: deliveryThread(runId) },
      durability: 'sync',
      recursionLimit: 1_000,
    });
  }
}
