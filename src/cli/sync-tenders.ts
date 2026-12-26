// Saves the open tenders of mr.gov.il in the database. Free: it calls no model. It reads the site,
// so it works only inside the visiting hours. The first time takes about half an hour. Later syncs read
// only new and changed tenders. When it is stopped, the next one continues.
//
//   pnpm tenders:sync
import { createLogger } from '../log.ts';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { PoliteFetcher } from '../source/polite-fetcher.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';
import { syncTenders } from '../sync.ts';

const db = openDatabase('data/agent.sqlite');
try {
  const { error, metrics } = await syncTenders({
    source: new MrGovIlSource(new PoliteFetcher({ cacheDir: 'data/mr-gov-il' })),
    store: new TenderStore(db),
    now: () => new Date(),
    log: createLogger(),
  });
  console.log(JSON.stringify({ ...metrics, error }, null, 2));
} finally {
  db.close();
}
