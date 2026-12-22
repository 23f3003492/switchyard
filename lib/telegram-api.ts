import type { Chat, Msg } from "./types.ts";

export interface SendItem { msg: Msg; text: string }
/** Everything the worker needs from Telegram. Implemented for real in telegram.ts and in memory in telegram-fake.ts. */
export interface Telegram {
  /** Up to 100 messages newer than `id`, oldest first. */
  after(chat: Chat, id: number): Promise<Msg[]>;
  /** Up to 100 messages older than `id`, oldest first. */
  before(chat: Chat, id: number): Promise<Msg[]>;
  latestId(chat: Chat): Promise<number>;
  /** Id of the nth newest message, or 1 when the chat is shorter than that. */
  nthNewestId(chat: Chat, n: number): Promise<number>;
  /** null = deleted. */
  byIds(chat: Chat, ids: number[]): Promise<(Msg | null)[]>;
  adminIds(chat: Chat): Promise<Set<string>>;
  /** Sends one message, or an album. `keys` make retries idempotent. Returns the new ids, 0 where unknown. */
  send(from: Chat, to: Chat, items: SendItem[], mode: "forward" | "copy" | "edited", keys: string[]): Promise<number[]>;
  edit(chat: Chat, id: number, item: SendItem): Promise<void>;
  remove(chat: Chat, ids: number[]): Promise<void>;
  chats(): Promise<Chat[]>;
  /** Looks up a public chat by @username or t.me link. */
  find(query: string): Promise<Chat | null>;
  close(): Promise<void>;
}

/** Telegram asked us to wait. */
export class FloodError extends Error { seconds: number; constructor(seconds: number) { super(`Telegram asked for a ${seconds}s pause`); this.seconds = seconds; } }
/** The saved login no longer works. */
export class SignedOutError extends Error { constructor() { super("Telegram ended this login. Sign in again in Settings."); } }

export interface Credentials {
  apiId: number; apiHash: string; phone: string; session: string;
  stage: "code" | "qr" | "password" | "ready"; qr?: string; codeHash?: string; viaApp?: boolean; hint?: string; me?: string;
}
