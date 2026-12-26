// Sends the traces of the last week that LangSmith does not have yet. It SENDS, so only a person runs
// it. A run does the same by itself when it ends. Use this to try the key, which costs nothing.
//
//   pnpm send:traces
import { langSmithFromEnvironment, sendTraces } from '../langsmith/send.ts';
import { createLogger } from '../log.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { DATABASE_FILE } from './files.ts';

const settings = langSmithFromEnvironment();
if (!settings) throw new Error('Set LANGSMITH_API_KEY first. See DEPLOY.md');
const db = openDatabase(DATABASE_FILE);
try {
  const { sent, failed } = await sendTraces({ store: new Store(db), settings, now: () => new Date(), log: createLogger() });
  console.log(`Sent ${sent} ${sent === 1 ? 'trace' : 'traces'} to the project ${settings.project}.`);
  if (failed) process.exitCode = 1;
} finally {
  db.close();
}
