import { createHash } from "node:crypto";
import bigInt from "big-integer";
import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { computeCheck } from "telegram/Password.js";
import { LogLevel } from "telegram/extensions/Logger.js";
import type { Chat, ChatKind, Msg, MsgKind } from "./types.ts";
import { FloodError, SignedOutError, type Credentials, type SendItem, type Telegram } from "./telegram-api.ts";

const PAGE = 100;

const FRIENDLY: Record<string, string> = {
  API_ID_INVALID: "That API ID and hash don't match. Copy both again from my.telegram.org.",
  PHONE_NUMBER_INVALID: "That phone number isn't valid. Include the country code, like +91…",
  PHONE_NUMBER_BANNED: "Telegram has banned this phone number.",
  PHONE_NUMBER_UNOCCUPIED: "No Telegram account uses this number.",
  PHONE_CODE_INVALID: "That code is wrong. Check it and try again.",
  PHONE_CODE_EXPIRED: "That code has expired. Start again to get a new one.",
  PASSWORD_HASH_INVALID: "That two-step password is wrong.",
  CHAT_WRITE_FORBIDDEN: "You can't post in the destination chat",
  CHAT_ADMIN_REQUIRED: "You need to be an admin of the destination chat",
  CHAT_FORWARDS_RESTRICTED: "The source chat blocks forwarding",
  CHANNEL_PRIVATE: "You no longer have access to this chat",
  CHANNEL_INVALID: "This chat can't be found. Pick it again in the rule.",
  PEER_ID_INVALID: "This chat can't be found. Pick it again in the rule.",
};
const SIGNED_OUT = ["AUTH_KEY_UNREGISTERED", "AUTH_KEY_DUPLICATED", "SESSION_REVOKED", "SESSION_EXPIRED", "USER_DEACTIVATED", "USER_DEACTIVATED_BAN"];

function translate(e: any): Error {
  const code: string = e?.errorMessage ?? "";
  if (SIGNED_OUT.includes(code)) return new SignedOutError();
  if (typeof e?.seconds === "number") return new FloodError(e.seconds);
  const err: any = new Error(FRIENDLY[code] ?? (code || e?.message || String(e)));
  err.code = code;
  // Telegram refuses these every time, so retrying only wastes the send budget.
  err.permanent = e?.code >= 400 && e?.code < 420;
  return err;
}

function newClient(apiId: number, apiHash: string, session: string) {
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 3, requestRetries: 2, floodSleepThreshold: 5, autoReconnect: false,
    deviceModel: "Switchyard", appVersion: "1.0", systemVersion: "Web",
  });
  client.setLogLevel(LogLevel.NONE);
  client.onError = async () => {};
  return client;
}

/** Runs `work` on a short-lived connection and always closes it, so one login is never open twice. */
async function connected<T>(apiId: number, apiHash: string, session: string, work: (c: TelegramClient) => Promise<T>): Promise<T> {
  const client = newClient(apiId, apiHash, session);
  try {
    await client.connect();
    return await work(client);
  } catch (e) { throw translate(e); } finally { await client.destroy().catch(() => {}); }
}

const saved = (c: TelegramClient) => (c.session as StringSession).save();
const nameOf = (u: any) => [u?.firstName, u?.lastName].filter(Boolean).join(" ") || u?.username || "Telegram user";

export async function startLogin(apiId: number, apiHash: string, phone: string): Promise<Credentials> {
  return connected(apiId, apiHash, "", async (c) => {
    const { phoneCodeHash, isCodeViaApp } = await c.sendCode({ apiId, apiHash }, phone);
    return { apiId, apiHash, phone, session: saved(c), stage: "code", codeHash: phoneCodeHash, viaApp: isCodeViaApp };
  });
}

export async function submitCode(cred: Credentials, code: string): Promise<Credentials> {
  return connected(cred.apiId, cred.apiHash, cred.session, async (c) => {
    try {
      const res: any = await c.invoke(new Api.auth.SignIn({ phoneNumber: cred.phone, phoneCodeHash: cred.codeHash!, phoneCode: code }));
      if (res instanceof Api.auth.AuthorizationSignUpRequired) throw new Error("No Telegram account uses this number.");
      return { ...cred, stage: "ready", codeHash: undefined, me: nameOf(res.user), session: saved(c) };
    } catch (e: any) {
      if (e?.errorMessage !== "SESSION_PASSWORD_NEEDED") throw e;
      const info = await c.invoke(new Api.account.GetPassword());
      return { ...cred, stage: "password", hint: info.hint ?? "", session: saved(c) };
    }
  });
}

/** Shows a login QR code, or finishes the login once it has been scanned. Call repeatedly. */
export async function qrLogin(apiId: number, apiHash: string, session: string): Promise<Credentials> {
  return connected(apiId, apiHash, session, async (c) => {
    const base = { apiId, apiHash, phone: "" };
    try {
      let res: any = await c.invoke(new Api.auth.ExportLoginToken({ apiId, apiHash, exceptIds: [] }));
      if (res instanceof Api.auth.LoginTokenMigrateTo) {
        await (c as any)._switchDC(res.dcId);
        res = await c.invoke(new Api.auth.ImportLoginToken({ token: res.token }));
      }
      if (res instanceof Api.auth.LoginTokenSuccess) return { ...base, stage: "ready", me: nameOf((res.authorization as any).user), session: saved(c) };
      return { ...base, stage: "qr", qr: `tg://login?token=${Buffer.from(res.token).toString("base64url")}`, session: saved(c) };
    } catch (e: any) {
      if (e?.errorMessage !== "SESSION_PASSWORD_NEEDED") throw e;
      const info = await c.invoke(new Api.account.GetPassword());
      return { ...base, stage: "password", hint: info.hint ?? "", session: saved(c) };
    }
  });
}

export async function submitPassword(cred: Credentials, password: string): Promise<Credentials> {
  return connected(cred.apiId, cred.apiHash, cred.session, async (c) => {
    const srp = await computeCheck(await c.invoke(new Api.account.GetPassword()), password);
    const res: any = await c.invoke(new Api.auth.CheckPassword({ password: srp }));
    return { ...cred, stage: "ready", codeHash: undefined, hint: undefined, me: nameOf(res.user), session: saved(c) };
  });
}

export async function endLogin(cred: Credentials): Promise<void> {
  await connected(cred.apiId, cred.apiHash, cred.session, (c) => c.invoke(new Api.auth.LogOut()));
}

const channelId = (id: string) => id.replace(/^-100/, "");
function peer(chat: Chat): Api.TypeInputPeer {
  if (chat.kind === "group") return new Api.InputPeerChat({ chatId: bigInt(chat.id.replace("-", "")) });
  if (!chat.hash) throw new Error(`Pick "${chat.title}" again in the rule`);
  const accessHash = bigInt(chat.hash);
  return chat.kind === "channel"
    ? new Api.InputPeerChannel({ channelId: bigInt(channelId(chat.id)), accessHash })
    : new Api.InputPeerUser({ userId: bigInt(chat.id), accessHash });
}

const peerId = (p: any): string => !p ? "" : p.userId ? String(p.userId) : p.channelId ? `-100${p.channelId}` : p.chatId ? `-${p.chatId}` : "";

function describe(media: any): Pick<Msg, "kind" | "fileName" | "fileSize" | "mediaId"> {
  const none = { fileName: "", fileSize: 0 };
  if (!media || media instanceof Api.MessageMediaWebPage || media instanceof Api.MessageMediaEmpty) return { kind: "TEXT", ...none };
  if (media instanceof Api.MessageMediaPhoto) {
    const sizes: any[] = (media.photo as any)?.sizes ?? [];
    const biggest = Math.max(0, ...sizes.map((s) => s.size ?? Math.max(0, ...(s.sizes ?? []))));
    return { kind: "PHOTO", fileName: "", fileSize: biggest, mediaId: media.photo ? String(media.photo.id) : undefined };
  }
  if (!(media instanceof Api.MessageMediaDocument) || !(media.document instanceof Api.Document)) return { kind: "OTHER", ...none };
  const doc = media.document;
  let kind: MsgKind = "DOCUMENT", fileName = "";
  for (const a of doc.attributes) {
    if (a instanceof Api.DocumentAttributeFilename) fileName = a.fileName;
    else if (a instanceof Api.DocumentAttributeSticker) kind = "OTHER";
    else if (a instanceof Api.DocumentAttributeAudio) kind = a.voice ? "VOICE" : "AUDIO";
    else if (a instanceof Api.DocumentAttributeVideo && kind === "DOCUMENT") kind = "VIDEO";
  }
  return { kind, fileName, fileSize: Number(doc.size), mediaId: String(doc.id) };
}

function inputMedia(media: any): Api.TypeInputMedia {
  if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) {
    const { id, accessHash, fileReference } = media.photo;
    return new Api.InputMediaPhoto({ id: new Api.InputPhoto({ id, accessHash, fileReference }), spoiler: media.spoiler });
  }
  const { id, accessHash, fileReference } = media.document as Api.Document;
  return new Api.InputMediaDocument({ id: new Api.InputDocument({ id, accessHash, fileReference }), spoiler: media.spoiler });
}

const randomId = (key: string) => bigInt(BigInt.asIntN(64, createHash("sha256").update(key).digest().readBigInt64LE(0)).toString());

function newIds(result: any, randomIds: bigInt.BigInteger[]): number[] {
  if (result instanceof Api.UpdateShortSentMessage) return [result.id];
  const map = new Map<string, number>();
  for (const u of result?.updates ?? []) if (u instanceof Api.UpdateMessageID && u.randomId) map.set(String(u.randomId), u.id);
  return randomIds.map((r) => map.get(String(r)) ?? 0);
}

function toChat(e: any): Chat {
  const kind: ChatKind = e instanceof Api.User ? "user" : e instanceof Api.Chat ? "group" : "channel";
  return {
    id: kind === "user" ? String(e.id) : kind === "group" ? `-${e.id}` : `-100${e.id}`,
    title: e.self ? "Saved Messages" : e.title || nameOf(e), kind, hash: e.accessHash ? String(e.accessHash) : undefined,
    canPost: kind !== "channel" || !e.broadcast || !!e.creator || !!e.adminRights?.postMessages, broadcast: !!e.broadcast,
  };
}

class RealTelegram implements Telegram {
  private c: TelegramClient;
  constructor(c: TelegramClient) { this.c = c; }

  private async call<R>(req: { __response: R } & Api.AnyRequest): Promise<R> {
    try { return await this.c.invoke(req as any) as R; } catch (e) { throw translate(e); }
  }

  private convert(result: any, chat: Chat): Msg[] {
    const verified = new Set<string>();
    let locked = false;
    for (const u of result.users ?? []) if (u.verified) verified.add(String(u.id));
    for (const ch of result.chats ?? []) {
      const id = ch instanceof Api.Channel ? `-100${ch.id}` : `-${ch.id}`;
      if (ch.verified) verified.add(id);
      if (id === chat.id && ch.noforwards) locked = true;
    }
    return (result.messages ?? []).filter((m: any) => !(m instanceof Api.MessageEmpty)).map((m: any): Msg => {
      const service = !(m instanceof Api.Message);
      const senderId = peerId(m.fromId) || chat.id;
      return {
        id: m.id, date: m.date, editDate: m.editDate ?? 0, text: m.message ?? "", groupId: m.groupedId ? String(m.groupedId) : undefined,
        ...describe(m.media), senderId, anonymous: chat.kind !== "user" && senderId === chat.id, verified: verified.has(senderId),
        noForwards: locked || !!m.noforwards, service, raw: m,
      };
    });
  }

  private async history(chat: Chat, offsetId: number, addOffset: number, limit: number) {
    const res = await this.call(new Api.messages.GetHistory({
      peer: peer(chat), offsetId, addOffset, limit, offsetDate: 0, maxId: 0, minId: 0, hash: bigInt.zero,
    }));
    return this.convert(res, chat).sort((a, b) => a.id - b.id);
  }

  async after(chat: Chat, id: number) { return (await this.history(chat, id + 1, -PAGE, PAGE)).filter((m) => m.id > id); }
  async before(chat: Chat, id: number) { return (await this.history(chat, id, 0, PAGE)).filter((m) => m.id < id); }
  async latestId(chat: Chat) { return (await this.history(chat, 0, 0, 1))[0]?.id ?? 0; }
  async nthNewestId(chat: Chat, n: number) { return (await this.history(chat, 0, n - 1, 1))[0]?.id ?? 1; }

  async byIds(chat: Chat, ids: number[]) {
    const id = ids.map((x) => new Api.InputMessageID({ id: x }));
    const res = chat.kind === "channel"
      ? await this.call(new Api.channels.GetMessages({ channel: this.channel(chat), id }))
      : await this.call(new Api.messages.GetMessages({ id }));
    const found = new Map(this.convert(res, chat).map((m) => [m.id, m]));
    return ids.map((x) => found.get(x) ?? null);
  }

  private channel(chat: Chat) { return new Api.InputChannel({ channelId: bigInt(channelId(chat.id)), accessHash: bigInt(chat.hash ?? "0") }); }

  async adminIds(chat: Chat) {
    if (chat.kind === "channel") {
      const res: any = await this.call(new Api.channels.GetParticipants({
        channel: this.channel(chat), filter: new Api.ChannelParticipantsAdmins(), offset: 0, limit: 200, hash: bigInt.zero,
      }));
      return new Set<string>((res.participants ?? []).map((p: any) => String(p.userId)));
    }
    if (chat.kind === "group") {
      const res: any = await this.call(new Api.messages.GetFullChat({ chatId: bigInt(chat.id.replace("-", "")) }));
      const list: any[] = res.fullChat.participants?.participants ?? [];
      return new Set(list.filter((p) => !(p instanceof Api.ChatParticipant)).map((p) => String(p.userId)));
    }
    return new Set<string>();
  }

  async send(from: Chat, to: Chat, items: SendItem[], mode: "forward" | "copy" | "edited", keys: string[]) {
    const ids = keys.map(randomId);
    const toPeer = peer(to);
    const raws = items.map((i) => i.msg.raw as Api.Message);
    let req: any;
    if (mode !== "edited" || items.some((i) => i.msg.kind === "OTHER")) {
      req = new Api.messages.ForwardMessages({ fromPeer: peer(from), toPeer, id: items.map((i) => i.msg.id), randomId: ids, dropAuthor: mode !== "forward" });
    } else if (items.length > 1) {
      req = new Api.messages.SendMultiMedia({
        peer: toPeer,
        multiMedia: items.map((i, n) => new Api.InputSingleMedia({ media: inputMedia(raws[n].media), randomId: ids[n], message: i.text, entities: this.entities(i) })),
      });
    } else if (items[0].msg.kind === "TEXT") {
      req = new Api.messages.SendMessage({ peer: toPeer, message: items[0].text, entities: this.entities(items[0]), randomId: ids[0], noWebpage: !raws[0].media });
    } else {
      req = new Api.messages.SendMedia({ peer: toPeer, media: inputMedia(raws[0].media), message: items[0].text, entities: this.entities(items[0]), randomId: ids[0] });
    }
    try { return newIds(await this.call(req), ids); } catch (e: any) {
      if (e.code === "RANDOM_ID_DUPLICATE") return ids.map(() => 0); // an earlier attempt already got through
      throw e;
    }
  }

  /** Formatting survives while the original text is still in there, for example under a header. */
  private entities(i: SendItem) {
    const list = (i.msg.raw as Api.Message)?.entities;
    const at = i.msg.text ? i.text.indexOf(i.msg.text) : -1;
    if (at < 0 || !list) return undefined;
    if (at > 0) return list.map((e: any) => new e.constructor({ offset: e.offset + at, length: e.length, url: e.url, userId: e.userId, language: e.language, documentId: e.documentId, collapsed: e.collapsed }));
    return list;
  }

  async edit(chat: Chat, id: number, item: SendItem) {
    try {
      await this.call(new Api.messages.EditMessage({ peer: peer(chat), id, message: item.text, entities: this.entities(item) }));
    } catch (e: any) { if (e.code !== "MESSAGE_NOT_MODIFIED") throw e; }
  }

  async remove(chat: Chat, ids: number[]) {
    if (chat.kind === "channel") await this.call(new Api.channels.DeleteMessages({ channel: this.channel(chat), id: ids }));
    else await this.call(new Api.messages.DeleteMessages({ id: ids, revoke: true }));
  }

  async chats() {
    const out: Chat[] = [];
    try {
      for (const d of await this.c.getDialogs({ limit: 500 })) {
        const e: any = d.entity;
        if (!e || e.left || e.deactivated || e instanceof Api.ChatForbidden || e instanceof Api.ChannelForbidden) continue;
        out.push(toChat(e));
      }
    } catch (e) { throw translate(e); }
    return out;
  }

  async find(query: string) {
    const name = query.trim().replace(/^(?:https?:\/\/)?t\.me\//i, "").replace(/^@/, "").split("/")[0];
    if (!/^[A-Za-z]\w{3,}$/.test(name)) return null;
    const res: any = await this.call(new Api.contacts.ResolveUsername({ username: name }));
    const e: any = res.chats?.[0] ?? res.users?.[0];
    return e ? toChat(e) : null;
  }

  async close() { await this.c.destroy().catch(() => {}); }
}

export async function openTelegram(cred: Credentials): Promise<Telegram> {
  const client = newClient(cred.apiId, cred.apiHash, cred.session);
  try { await client.connect(); } catch (e) { await client.destroy().catch(() => {}); throw translate(e); }
  return new RealTelegram(client);
}
