// Gives every open tender its types of business, such as food or software. PAID: it calls the cheap model, for
// about a cent the first time and far less each day, and never more than SORT_MAX_COST_USD. It never asks
// mr.gov.il, and a tender that is sorted already costs nothing.
//
//   pnpm paid:sort
import { sortTenders } from '../daily/sort.ts';
import { createLogger } from '../log.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { DATABASE_FILE } from './files.ts';

const db = openDatabase(DATABASE_FILE);
try {
  const result = await sortTenders({
    store: new Store(db),
    connect: (onRequest) => modelFromEnvironment(process.env, undefined, undefined, onRequest),
    now: () => new Date(),
    log: createLogger(),
  });
  console.log(JSON.stringify(result, null, 2));
} finally {
  db.close();
}
