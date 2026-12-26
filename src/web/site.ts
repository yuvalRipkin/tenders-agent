import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Logger } from '../log.ts';
import { FactsSchema } from './facts.ts';
import type { Refusal, Visitors } from './visitors.ts';

const MessageSchema = z.strictObject({
  visitor: z.uuid().nullable(), text: z.string().trim().min(1).max(2_000), company: FactsSchema, companyChanged: z.boolean(),
  openTender: z.string().regex(/^\d{1,20}$/).nullable(),
  replies: z.record(z.string().max(40), z.enum(['yes', 'no', 'unknown'])).nullable(),
});

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  // The app sets its own content policy. A page can say this part only in a header.
  'content-security-policy': "frame-ancestors 'none'",
};
const STATUS: Record<Refusal, number> = { too_many_messages: 429, busy: 503, ended: 410, company: 422 };

const json = (body: object, status = 200) => Response.json(body, { status, headers: { ...HEADERS, 'cache-control': 'no-store' } });

/** Reads the built app into memory. Only a file that was there at the start can be asked for. */
export function readApp(folder: string, provider: string): Map<string, { type: string; body: Buffer }> {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const app = new Map(files.map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    const type = TYPES[path.extname(file)];
    if (!type) throw new Error(`No type for ${file}`);
    return [`/${path.relative(folder, file).split(path.sep).join('/')}`, { type, body: readFileSync(file) }];
  }));
  const page = app.get('/index.html');
  const html = page?.body.toString().replace('<html ', `<html data-chat="${provider}" `);
  if (!html?.includes('data-chat')) throw new Error(`${folder} holds no built web app. Run pnpm --dir web build`);
  // Tells the app that there is a conversation here, and who reads what a visitor writes. On a host with files only, there is none.
  app.set('/', { type: TYPES['.html']!, body: Buffer.from(html) });
  app.delete('/index.html');
  return app;
}

/** The web app and its conversation. `address` is where the request came from. */
export function site(app: ReturnType<typeof readApp>, visitors: Pick<Visitors, 'say'>, log: Logger) {
  async function chat(request: Request, address: string): Promise<Response> {
    // Another site could otherwise spend the money of this one through its own visitors.
    const from = request.headers.get('sec-fetch-site');
    if ((from !== null && from !== 'same-origin') || !request.headers.get('content-type')?.startsWith('application/json')) return json({ refused: 'wrong_request' }, 403);
    const { data } = MessageSchema.safeParse(await request.json().catch(() => null));
    if (!data) return json({ refused: 'wrong_request' }, 400);
    const said = await visitors.say(data, address);
    return json(said, 'refused' in said ? STATUS[said.refused] : 200);
  }

  return async (request: Request, address: string): Promise<Response> => {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/api/chat') return request.method === 'POST' ? await chat(request, address) : json({ refused: 'wrong_request' }, 405);
      const file = request.method === 'GET' || request.method === 'HEAD' ? app.get(pathname) : undefined;
      if (!file) return new Response('Not found', { status: 404, headers: HEADERS });
      const cache = pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      return new Response(new Uint8Array(file.body), { headers: { ...HEADERS, 'content-type': file.type, 'cache-control': cache } });
    } catch (err) {
      log.error({ err }, 'a request to the web app failed');
      return json({ refused: 'failed' }, 500);
    }
  };
}
