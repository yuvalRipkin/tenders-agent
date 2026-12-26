// Saves a copy of the database before an update, or puts it back. Free. deploy/update.sh runs it.
//
//   node src/cli/back-up.ts save <name>
//   node src/cli/back-up.ts restore <name>    # only when this version cannot read the database of now
import { restoreIfNeeded, saveBackup } from '../store/backup.ts';
import { BACKUP_FOLDER, CHECKPOINT_FILE, DATABASE_FILE } from './files.ts';

const [action, name = ''] = process.argv.slice(2);
if (!/^[0-9a-f]{40,64}$/.test(name)) throw new Error('The name must be the id of a commit');
const backups = { files: [DATABASE_FILE, CHECKPOINT_FILE], folder: BACKUP_FOLDER };

if (action === 'save') {
  saveBackup(backups, name);
} else if (action === 'restore') {
  console.log(restoreIfNeeded(backups, name)
    ? 'Put back the database from before the update.'
    : 'This version can read the database, so nothing was put back.');
} else {
  throw new Error('Say save or restore');
}
