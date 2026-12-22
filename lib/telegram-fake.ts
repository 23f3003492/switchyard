// In-memory Telegram for tests and `npm run demo`. Never used in a deployment.
import type { Chat, Msg } from "./types.ts";
import type { SendItem, Telegram } from "./telegram-api.ts";

export interface Delivery { to: string; ids: number[]; texts: string[]; mode: string; keys: string[] }
export class FakeTelegram implements Telegram {
  messages = new Map<string, Msg[]>();
  sent: Delivery[] = [];
  edits: { to: string; id: number; text: string }[] = [];
  removed: { to: string; ids: number[] }[] = [];
  failures: Error[] = [];
  chatList: Chat[] = [];
  admins = new Set<string>();
  onSend?: () => void;
  private next = 1000;

  post(chat: string, m: Partial<Msg> = {}): Msg {
    const list = this.messages.get(chat) ?? [];
    const msg: Msg = {
      id: (list.at(-1)?.id ?? 0) + 1, date: Math.floor(Date.now() / 1000), editDate: 0, text: "", kind: "TEXT", fileName: "", fileSize: 0,
      senderId: chat, anonymous: true, verified: false, noForwards: false, service: false, ...m,
    };
    this.messages.set(chat, [...list, msg]);
    return msg;
  }
  private list(chat: Chat) { return this.messages.get(chat.id) ?? []; }
  async after(chat: Chat, id: number) { return this.list(chat).filter((m) => m.id > id).slice(0, 100); }
  async before(chat: Chat, id: number) { return this.list(chat).filter((m) => m.id < id).slice(-100); }
  async latestId(chat: Chat) { return this.list(chat).at(-1)?.id ?? 0; }
  async nthNewestId(chat: Chat, n: number) { return this.list(chat).at(-n)?.id ?? 1; }
  async byIds(chat: Chat, ids: number[]) { return ids.map((id) => this.list(chat).find((m) => m.id === id) ?? null); }
  async adminIds() { return this.admins; }
  async send(_from: Chat, to: Chat, items: SendItem[], mode: string, keys: string[]) {
    const error = this.failures.shift();
    if (error) throw error;
    const ids = items.map(() => this.next++);
    this.sent.push({ to: to.id, ids, texts: items.map((i) => i.text), mode, keys });
    this.onSend?.();
    return ids;
  }
  async edit(chat: Chat, id: number, item: SendItem) { this.edits.push({ to: chat.id, id, text: item.text }); }
  async remove(chat: Chat, ids: number[]) { this.removed.push({ to: chat.id, ids }); }
  async chats() { return this.chatList; }
  async find() { return null; }
  async close() {}
}

export function demoTelegram(): FakeTelegram {
  const g = globalThis as any;
  if (g.__switchyardFake) {
    // Every connection finds something new, so the demo has live traffic.
    const t: FakeTelegram = g.__switchyardFake, n = t.messages.get("-1001000000001")!.length;
    t.post("-1001000000001", { kind: "VIDEO", fileName: `Fresh Upload ${n} (2026) 1080p.mkv`, text: `🎬 Fresh Upload ${n} (2026) 1080p.mkv\nvia @uploads`, fileSize: 9e8 });
    return t;
  }
  const t = new FakeTelegram();
  t.chatList = [
    { id: "-1001000000001", title: "Film Uploads", kind: "channel", canPost: false, broadcast: true },
    { id: "-1001000000002", title: "Series Drop", kind: "channel", canPost: false, broadcast: true },
    { id: "-1001000000003", title: "My Movie Shelf", kind: "channel", canPost: true, broadcast: true },
    { id: "-1001000000004", title: "Series Shelf", kind: "channel", canPost: true, broadcast: true },
    { id: "-2000000005", title: "Weekend watchers", kind: "group", canPost: true },
    { id: "777", title: "Saved Messages", kind: "user", canPost: true },
  ];
  const titles = ["Harbour Lights (2021) 1080p WEB-DL.mkv", "Night Ferry 2019 720p.mkv", "Paper Moons (2023) 2160p.mkv.001", "Harbour Lights sample.mkv"];
  for (let i = 0; i < 240; i++) {
    const fileName = titles[i % titles.length].replace(" ", ` ${Math.floor(i / 4) + 1} `);
    t.post("-1001000000001", { kind: "VIDEO", fileName, text: `🎬 ${fileName}\nvia @uploads #movies`, fileSize: (i % 4 === 3 ? 20 : 1400) * 1048576 });
  }
  for (let i = 1; i <= 30; i++) t.post("-1001000000002", { kind: "VIDEO", fileName: `Tidewater S01E${String(i).padStart(2, "0")} 1080p.mkv`, fileSize: 6e8 });
  return (g.__switchyardFake = t);
}
