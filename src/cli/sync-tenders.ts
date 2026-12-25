// Saves the open tenders of mr.gov.il in the database. Free: it calls no model. It reads the site,
// so it works only inside the visiting hours. The first time takes over an hour. Later syncs read
// only new and changed tenders. When it is stopped, the next one continues.
//
//   pnpm tenders:sync
import { syncTenders } from '../daily/sync.ts';
import { createLogger } from '../log.ts';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { PoliteFetcher } from '../source/polite-fetcher.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';
import { DATABASE_FILE, SITE_FOLDER } from './files.ts';

const db = openDatabase(DATABASE_FILE);
try {
  const { error, metrics } = await syncTenders({
    source: new MrGovIlSource(new PoliteFetcher({ cacheDir: SITE_FOLDER })),
    store: new TenderStore(db),
    now: () => new Date(),
    log: createLogger(),
  });
  console.log(JSON.stringify({ ...metrics, error }, null, 2));
} finally {
  db.close();
}
