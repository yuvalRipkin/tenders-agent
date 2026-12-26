// The web app with a real conversation. PAID: each message can call a model, up to WEB_LIMITS for all
// visitors together. It reads the tenders that the app shows, and never the database of the agent.
//
//   pnpm paid:web --port 8030
import { mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { parseArgs } from 'node:util';
import { loadCompany } from '../company.ts';
import { createLogger } from '../log.ts';
import { connectChatModel, modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { openDatabase } from '../store/database.ts';
import { ChatStore } from '../store/chat.ts';
import { savedForDemo } from '../web/saved-files.ts';
import { readApp, site } from '../web/site.ts';
import { Visitors } from '../web/visitors.ts';
import { DEFAULT_COMPANY, DEFAULT_PROFILE, WEB_SPENDING_FILE } from './files.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8030' },
    // Only this machine, unless a proxy in front of it needs another address.
    host: { type: 'string', default: '127.0.0.1' },
    /** Behind a proxy that adds the address of the visitor to X-Forwarded-For. Without one, anyone could write it. */
    'behind-proxy': { type: 'boolean', default: false },
    app: { type: 'string', default: 'web/dist' },
    /** The folder with what the app shows. */
    saved: { type: 'string', default: 'web/src/data/saved' },
  },
});
modelFromEnvironment();
const log = createLogger();
const profile = loadProfile(DEFAULT_PROFILE);
mkdirSync('data', { recursive: true });
const db = openDatabase(WEB_SPENDING_FILE);
const visitors = new Visitors({
  ...savedForDemo(values.saved, loadCompany(DEFAULT_COMPANY), profile),
  spending: new ChatStore(db), connect: connectChatModel, profile, now: () => new Date(), log,
});
/** As the page names the company that gets the messages. */
const PROVIDER_NAMES: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };
const provider = PROVIDER_NAMES[process.env['MODEL_PROVIDER'] || 'openai'];
if (!provider) throw new Error('The page has no name for this model provider');
const answer = site(readApp(values.app, provider), visitors, log);

const MOST_BYTES = 200_000;
async function bodyOf(message: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of message as AsyncIterable<Buffer>) {
    bytes += part.length;
    if (bytes > MOST_BYTES) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const server = createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (message, reply) => {
  void (async () => {
    const forwarded = values['behind-proxy'] ? String(message.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '';
    const body = await bodyOf(message);
    if (body === null) {
      reply.writeHead(413, { connection: 'close' }).end();
      return;
    }
    const headers = new Headers();
    for (const name of ['content-type', 'sec-fetch-site']) {
      const value = message.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    const method = message.method ?? 'GET';
    const request = new Request(new URL(message.url ?? '/', 'http://web'), { method, headers, ...(method === 'POST' ? { body: new Uint8Array(body) } : {}) });
    const response = await answer(request, forwarded || (message.socket.remoteAddress ?? ''));
    reply.writeHead(response.status, Object.fromEntries(response.headers));
    reply.end(method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
  })().catch((err: unknown) => {
    log.warn({ err }, 'a request was not readable');
    if (!reply.headersSent) reply.writeHead(400);
    reply.end();
  });
});
server.listen(Number(values.port), values.host, () => { log.info({ port: values.port }, 'the web app is ready'); });
const cleaner = setInterval(() => { visitors.forgetIdle(); }, 60_000);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(cleaner);
    server.close(() => {
      visitors.close();
      db.close();
    });
    server.closeIdleConnections();
  });
}
