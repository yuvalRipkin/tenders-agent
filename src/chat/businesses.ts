import { israelDate } from '../israel-time.ts';
import type { Business } from '../profile.ts';
import type { Turn } from '../store/chat.ts';
import { plain } from '../text.ts';
import { Conversation, HELP, type ConversationDeps, type Incoming } from './conversation.ts';
import { languageOf, type Language } from './text.ts';

const TEXTS = {
  he: {
    list: (current: string, others: string) => `אנחנו מדברים על ${current}. אפשר לעבור לעסק אחר ולכתוב רק את השם שלו: ${others}.`,
    switched: (name: string) => `עברנו לדבר על ${name}.`,
  },
  en: {
    list: (current: string, others: string) => `We are talking about ${current}. To switch to another business, write only its name: ${others}.`,
    switched: (name: string) => `Now we are talking about ${name}.`,
  },
} satisfies Record<Language, unknown>;

const LIST = /^\/?(?:עסקים|החלף עסק|להחליף עסק|business|businesses|switch business)$/i;
/** "Go to", and not "change" or "for", which people also use for the search itself. */
const GO = '(?:עבור|עברי|תעבור|תעברי|לעבור|נעבור|בוא נעבור|בואי נעבור|switch|go|move|let\'?s switch)';
const POLITE = '(?:\\s+(?:בבקשה|please|עכשיו|now|חזרה|back))?';
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
/** Matches a message that only says to go to this business. */
const switchTo = ({ name, profile }: Business) => {
  const names = [...new Set([name, profile.id, profile.id.replaceAll('-', ' ')])].map(escaped).join('|');
  return new RegExp(`^/?(?:${GO}${POLITE}\\s+(?:לעסק(?:\\s+של)?\\s+|ל-?|to\\s+(?:the\\s+)?))?(?:${names})(?:\\s+business)?${POLITE}$`, 'i');
};

/** What a channel needs from the conversation. `Conversation` alone does it for one business. */
export type Talk = Pick<Conversation, 'say' | 'undelivered' | 'delivered' | 'willSend' | 'answerProposal'>;

/**
 * The conversation about one of several businesses at a time. Each has its own `Conversation`, so
 * earlier messages, opinions and changes of one never reach another. Code alone decides which one a
 * message is about: the one that the person chose last in this channel, or the first of the setting.
 * Every reply starts with its name. With one business, nothing here shows.
 */
export class Businesses implements Talk {
  readonly #deps: Omit<ConversationDeps, 'profile'>;
  readonly #businesses: readonly [Business, ...Business[]];
  readonly #conversations: ReadonlyMap<string, Conversation>;

  constructor(businesses: readonly [Business, ...Business[]], deps: Omit<ConversationDeps, 'profile'>) {
    this.#deps = deps;
    this.#businesses = businesses;
    this.#conversations = new Map(businesses.map(({ profile }) => [profile.id, new Conversation({ ...deps, profile })]));
  }

  async say(incoming: Incoming): Promise<Turn | null> {
    const current = this.#current(incoming.channel);
    const text = (incoming.text ?? '').trim().replace(/[.!\s]+$/, '');
    if (this.#businesses.length > 1) {
      const chosen = this.#businesses.find((business) => switchTo(business).test(text));
      if (chosen) return this.#reply(incoming, text, chosen, (language) => TEXTS[language].switched(plain(chosen.name)));
      if (LIST.test(text)) return this.#reply(incoming, text, current, (language) => this.#list(current, language));
    }
    const turn = await this.#of(current.profile.id).say(incoming);
    return turn && this.#named(turn);
  }

  /** Later messages in this channel are about this business. Ignores one that is not in the setting. */
  choose(channel: string, profileId: string): void {
    if (this.#businesses.length > 1 && this.#conversations.has(profileId)) this.#deps.store.chat.chooseBusiness(channel, profileId);
  }

  undelivered(channel: string): Turn[] {
    return this.#first.undelivered(channel).map((turn) => this.#named(turn));
  }

  delivered(...args: Parameters<Conversation['delivered']>): void {
    this.#first.delivered(...args);
  }

  willSend(channel: string): void {
    this.#first.willSend(channel);
  }

  /** The proposal may be about another business than the one that the person talks about now. */
  answerProposal(proposalId: number, accept: boolean): { text: string; asked: Turn | null } {
    const { profileId } = this.#deps.store.chat.proposal(proposalId) ?? {};
    const { text, asked } = this.#of(profileId).answerProposal(proposalId, accept);
    return { text, asked: asked && this.#named(asked) };
  }

  /** These act on a channel or a turn, whatever the business. */
  get #first(): Conversation {
    return this.#of(this.#businesses[0].profile.id);
  }

  /** The first one for a business that is not in the setting any more. It refuses changes of others. */
  #of(profileId: string | undefined): Conversation {
    return (this.#conversations.get(profileId ?? '') ?? this.#conversations.get(this.#businesses[0].profile.id))!;
  }

  #current(channel: string): Business {
    const id = this.#deps.store.chat.chosenBusiness(channel);
    return this.#businesses.find(({ profile }) => profile.id === id) ?? this.#businesses[0];
  }

  /** Saves a message that code answers. It belongs to the business, so a "yes" after it cannot mean an older proposal. */
  #reply({ channel, messageId }: Incoming, message: string, { profile }: Business, write: (language: Language) => string): Turn | null {
    const { store, now } = this.#deps;
    const at = now();
    const id = store.chat.startTurn({ channel, profileId: profile.id, messageId: messageId ?? null, day: israelDate(at), message }, at);
    // It arrived before, and the person may have switched again since.
    if (id === null) return null;
    this.choose(channel, profile.id);
    store.chat.saveReply(id, { text: write(languageOf(message)) }, {}, at);
    const turn = store.chat.getTurn(id);
    return turn && this.#named(turn);
  }

  #list(current: Business, language: Language): string {
    const others = this.#businesses.filter((business) => business !== current).map(({ name }) => plain(name));
    return TEXTS[language].list(plain(current.name), others.join(', '));
  }

  /** The name is added here and not saved, because a reply can be shown again inside a later one. */
  #named(turn: Turn): Turn {
    const business = this.#businesses.find(({ profile }) => profile.id === turn.profileId);
    if (this.#businesses.length === 1 || !turn.reply) return turn;
    const help = business && HELP.test(turn.message.trim()) ? [this.#list(business, 'he'), this.#list(business, 'en')] : [];
    return { ...turn, reply: { ...turn.reply, text: [`## ${plain(business?.name ?? turn.profileId)}`, turn.reply.text, ...help].join('\n\n') } };
  }
}
