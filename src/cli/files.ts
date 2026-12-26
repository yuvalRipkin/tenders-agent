// Where the commands keep their files. All state is in `data/`, which is a volume in Docker (see DEPLOY.md).

export const DATABASE_FILE = 'data/agent.sqlite';
/** The saved state of runs and deliveries. */
export const CHECKPOINT_FILE = 'data/checkpoints.sqlite';
/** What the conversation on the web cost each day, and no words of anyone. */
export const WEB_SPENDING_FILE = 'data/web-spending.sqlite';
/** Copies of the two files above, from before the last updates. */
export const BACKUP_FOLDER = 'data/backups';
/** What `PoliteFetcher` saves: its lock, the time of the last request, and pages for `tenders:fetch`. */
export const SITE_FOLDER = 'data/mr-gov-il';
/** Of tenders, with a folder for each publication number. The triage service reads it too. */
export const DOCUMENTS_FOLDER = 'data/documents';

/** Exists once the schedule can work. Outside the volume, because each container has its own. */
export const READY_FILE = '/tmp/tenders-agent-ready';

export const DEFAULT_PROFILE = 'profiles/software.json';
/** Made up. Real facts of a company stay out of the repository, which is public: keep them in `data/`. */
export const DEFAULT_COMPANY = 'companies/example.json';
