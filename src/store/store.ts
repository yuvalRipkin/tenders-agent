import type Database from 'better-sqlite3';
import { ChatStore } from './chat.ts';
import { DayStore } from './days.ts';
import { FeedbackStore } from './feedback.ts';
import { MatchStore } from './matches.ts';
import { ReminderStore } from './reminders.ts';
import { RunStore } from './runs.ts';
import { TenderStore } from './tenders.ts';
import { TriageStore } from './triage.ts';
import { TypeStore } from './types.ts';

/** Everything that is saved in the database, by subject. A new subject gets a file of its own. */
export class Store {
  readonly tenders: TenderStore;
  readonly runs: RunStore;
  readonly matches: MatchStore;
  readonly feedback: FeedbackStore;
  readonly days: DayStore;
  readonly reminders: ReminderStore;
  readonly chat: ChatStore;
  readonly triage: TriageStore;
  readonly types: TypeStore;

  constructor(db: Database.Database) {
    this.tenders = new TenderStore(db);
    this.runs = new RunStore(db);
    this.feedback = new FeedbackStore(db);
    this.matches = new MatchStore(db, this.tenders, this.feedback);
    this.days = new DayStore(db);
    this.reminders = new ReminderStore(db);
    this.chat = new ChatStore(db);
    this.triage = new TriageStore(db);
    this.types = new TypeStore(db, this.tenders);
  }
}
