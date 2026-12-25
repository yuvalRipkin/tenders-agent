// Lets another agent use the saved tenders, over the Model Context Protocol on stdin and stdout.
// Free: it never calls a model and never requests a page of mr.gov.il. It opens no port, so only
// someone who can already start a program on this machine can use it.
//
//   node src/cli/mcp.ts        The client of the other agent starts it. DEPLOY.md shows how.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createLogger } from '../log.ts';
import { createMcpServer } from '../mcp/server.ts';
import { openDatabase, openForReading } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';
import { DATABASE_FILE } from './files.ts';

const log = createLogger();
const store = new TenderStore(openForReading(DATABASE_FILE));

serveStdio(
  () =>
    createMcpServer({
      store,
      log,
      // The right to write exists only while feedback is saved.
      saveFeedback: (feedback, at) => {
        const db = openDatabase(DATABASE_FILE);
        try {
          new TenderStore(db).addFeedback(feedback, at);
        } finally {
          db.close();
        }
      },
    }),
  { onerror: (error) => log.warn({ err: error }, 'connection problem') },
);
