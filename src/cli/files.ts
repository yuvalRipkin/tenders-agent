// Where the commands keep their files. All state is in `data/`, which is a volume in Docker (see DEPLOY.md).

export const DATABASE_FILE = 'data/agent.sqlite';
/** The saved state of runs and deliveries. */
export const CHECKPOINT_FILE = 'data/checkpoints.sqlite';
/** What `PoliteFetcher` saves: its lock, the time of the last request, and pages for `tenders:fetch`. */
export const SITE_FOLDER = 'data/mr-gov-il';

export const DEFAULT_PROFILE = 'profiles/software.json';
