import { randomUUID } from "node:crypto";
import { editCaption, hasEdits, localTime, route } from "./engine.ts";
import { parse, StoreError, unlockCommand, type Store } from "./store.ts";
import { FloodError, SignedOutError, type SendItem, type Telegram } from "./telegram-api.ts";
import { DEFAULT_SETTINGS, emptyState, type Chat, type Counter, type Job, type LogEntry, type Msg, type Rule, type Settings, type State } from "./types.ts";

export const LOCK = "lock";
const LOCK_SECONDS = 120; // longer than a function may live, so a crash can't leave two connections open
const LOG_SIZE = 300;
const RECENT = 100;

/** Telegram kills a login that is used from two places at once, so every connection goes through this lock. */
export async function withLock<T>(store: Store, waitMs: number, work: () => Promise<T>): Promise<T | null> {
  const token = randomUUID();
  const until = Date.now() + waitMs;
  while (!(await store.run(["SET", LOCK, token, "NX", "EX", LOCK_SECONDS]))[0]) {
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, 1000));
  }
  try { return await work(); } finally { await store.run(unlockCommand(LOCK, token)).catch(() => {}); }
}

/** Telegram gives a file one id wherever it is posted, so the same file is recognised in any chat. */
const fileId = (m: Msg) => (["PHOTO", "VIDEO", "DOCUMENT", "AUDIO"].includes(m.kind) ? m.mediaId : undefined);

/** Web link to the original. Only channels and supergroups have one. */
const linkTo = (chat: Chat, id: number) => (chat.kind === "channel" ? `https://t.me/c/${chat.id.replace("-100", "")}/${id}` : undefined);

class Halt extends Error { why: "off" | "paused" | "time"; constructor(why: "off" | "paused" | "time") { super(why); this.why = why; } }

/** Ends the whole run. After a database error that includes messages already sent: the next run offers them again
 *  under the same key and Telegram drops the repeat. */
const isFatal = (e: unknown) => e instanceof Halt || e instanceof FloodError || e instanceof SignedOutError || e instanceof StoreError;

interface SentRecord { rule: string; target: string; id: number }
const decode = (s: string | null): SentRecord[] => (s ? s.split("|").map((x) => { const [rule, target, id] = x.split(">"); return { rule, target, id: Number(id) }; }) : []);
const encode = (r: SentRecord[]) => r.map((x) => `${x.rule}>${x.target}>${x.id}`).join("|");

const preview = (m: Msg) => (m.fileName || m.text || `(${m.kind.toLowerCase()})`).replace(/\s+/g, " ").slice(0, 90);

/** Consecutive messages of the same album stay together. */
export function albums(msgs: Msg[]): Msg[][] {
  const out: Msg[][] = [];
  for (const m of msgs) {
    const last = out.at(-1);
    if (last && m.groupId && last[0].groupId === m.groupId) last.push(m); else out.push([m]);
  }
  return out;
}

export interface TickOptions { budgetMs: number; now?: () => number; sleep?: (ms: number) => Promise<void>; jobOnly?: boolean; /** Came from the scheduler, not from someone using the app. */ scheduled?: boolean }

export class Worker {
  private store: Store;
  private tg: Telegram;
  private rules: Rule[];
  private settings: Settings;
  private state: State;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private deadline: number;
  private jobOnly: boolean;
  private lastSend = 0;
  private logs: LogEntry[] = [];
  /** Files a preview has counted so far, as target:file. Nothing is stored for a preview. */
  private previewed = new Set<string>();
  private admins = new Map<string, Set<string>>();

  constructor(store: Store, tg: Telegram, rules: Rule[], settings: Settings, state: State, o: TickOptions) {
    this.store = store; this.tg = tg; this.rules = rules; this.settings = settings; this.state = state;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.deadline = this.now() + o.budgetMs;
    this.jobOnly = !!o.jobOnly;
  }

  async run(job: Job | null): Promise<void> {
    this.state.lastError = "";
    try {
      if (!this.jobOnly) {
        for (const [source, rules] of this.sources()) {
          try { await this.live(source, rules); } catch (e) {
            if (isFatal(e)) throw e;
            this.state.lastError = `${source.title}: ${(e as Error).message}`;
          }
        }
        await this.sync();
      }
      if (job && !job.done) await this.backfill(job);
    } catch (e) {
      if (e instanceof FloodError) {
        this.state.pausedUntil = this.now() + (e.seconds + 2) * 1000;
        this.state.lastError = `${e.message}. Forwarding continues by itself afterwards.`;
      } else if (!(e instanceof Halt)) throw e;
    } finally {
      this.state.lastRun = this.now();
      await this.save(job);
    }
  }

  private sources(): [Chat, Rule[]][] {
    const map = new Map<string, [Chat, Rule[]]>();
    for (const r of this.rules) {
      if (!r.enabled || !r.source || !r.targets.length) continue;
      if (!map.has(r.source.id)) map.set(r.source.id, [r.source, []]);
      map.get(r.source.id)![1].push(r);
    }
    return [...map.values()];
  }

  private rulesFor(id: string) { return this.sources().find(([s]) => s.id === id)?.[1] ?? []; }

  private async save(job: Job | null, extra: (string | number)[][] = []) {
    const logs = this.logs.splice(0);
    const cmds: (string | number)[][] = [["SET", "state", JSON.stringify(this.state)], ...extra];
    if (job) cmds.push(["SET", "job", JSON.stringify(job)]);
    if (logs.length) cmds.push(["LPUSH", "logs", ...logs.map((l) => JSON.stringify(l))], ["LTRIM", "logs", 0, LOG_SIZE - 1]);
    await this.store.run(...cmds);
  }

  private count(kind: "sent" | "failed" | "skipped", n: number, rule?: Rule) {
    const bump = (map: Record<string, Counter>, key: string) => { (map[key] ??= { sent: 0, failed: 0, skipped: 0 })[kind] += n; };
    bump(this.state.days, localTime(this.now() / 1000, this.settings.timeZone).date);
    const days = Object.keys(this.state.days).sort();
    for (const old of days.slice(0, -14)) delete this.state.days[old];
    if (rule) {
      bump(this.state.rules, rule.id);
      if (kind === "sent") this.state.rules[rule.id].last = this.now();
    }
  }

  private async live(source: Chat, rules: Rule[]) {
    const { cursors } = this.state;
    if (cursors[source.id] === undefined) {
      const latest = cursors[source.id] = await this.tg.latestId(source);
      const gap = this.state.missed[source.id];
      if (gap && latest > gap.from) gap.to = latest; else delete this.state.missed[source.id];
      return;
    }
    for (;;) {
      this.checkTime();
      const page = await this.tg.after(source, cursors[source.id]);
      const groups = this.whole(page);
      const known = await this.known(source, page, rules);
      for (const group of groups) {
        const plan = await this.plan(source, rules, group);
        // Rule delays: leave the message (and everything after it) for a later run instead of waiting here.
        const wait = plan.some((p) => p.msgs.length) ? Math.max(...plan.filter((p) => p.msgs.length).map((p) => p.rule.delaySeconds)) + this.settings.globalDelaySeconds : 0;
        if (group.at(-1)!.date * 1000 + wait * 1000 > this.now() && wait) return;
        await this.deliver(source, plan, group, known, null, () => { cursors[source.id] = group.at(-1)!.id; });
        cursors[source.id] = group.at(-1)!.id;
      }
      if (page.length < 100) return;
    }
  }

  /** Splits a page into albums, leaving out a last album that may continue on the next page. */
  private whole(page: Msg[]): Msg[][] {
    const groups = albums(page);
    if (page.length === 100 && groups.length > 1 && groups.at(-1)![0].groupId) groups.pop();
    return groups;
  }

  private async plan(source: Chat, rules: Rule[], group: Msg[]) {
    if (rules.some((r) => r.senderFilter === "ADMINS")) {
      if (!this.admins.has(source.id)) this.admins.set(source.id, await this.tg.adminIds(source));
      for (const m of group) m.admin = this.admins.get(source.id)!.has(m.senderId);
    }
    // Albums usually carry one caption, so its words count for every item.
    const caption = group.find((m) => m.text.trim())?.text ?? "";
    return route(rules, group.map((m) => (m.text.trim() ? m : { ...m, text: caption })), this.settings.timeZone)
      .map(({ rule, passing, reason }) => ({ rule, reason, msgs: group.filter((m) => passing.has(m.id)) }));
  }

  /** What has already been delivered, for one page of messages. */
  private async known(source: Chat, page: Msg[], rules: Rule[]) {
    const sent = new Map<number, SentRecord[]>();
    const files = new Map<string, Set<string>>();
    if (!page.length) return { sent, files };
    const ids = this.settings.dedupe === "DESTINATION" ? [...new Set(page.map(fileId).filter((x): x is string => !!x))] : [];
    const targets = ids.length ? [...new Set(rules.flatMap((r) => r.targets.map((t) => t.id)))] : [];
    const [rows, ...found] = await this.store.run(["HMGET", `sent:${source.id}`, ...page.map((m) => m.id)], ...targets.map((t) => ["HMGET", `files:${t}`, ...ids]));
    page.forEach((m, i) => sent.set(m.id, decode(rows[i])));
    targets.forEach((t, i) => files.set(t, new Set(ids.filter((_, n) => found[i][n]))));
    return { sent, files };
  }

  private async deliver(source: Chat, plan: Awaited<ReturnType<Worker["plan"]>>, group: Msg[], known: Awaited<ReturnType<Worker["known"]>>, job: Job | null, advance: () => void) {
    const mode = this.settings.dedupe;
    const handled = new Set<number>();
    let touched = false;
    const line = (rule: Rule, target: string, msg: Msg, more = 0) => ({
      t: this.now(), rule: rule.name, route: `${source.title} → ${target}`, text: preview(msg) + (more ? ` +${more}` : ""), link: linkTo(source, msg.id),
    });
    const skip = (rule: Rule, target: string, msg: Msg, reason: string, n: number) => {
      if (job) return;
      this.count("skipped", n, rule);
      this.logs.push({ ...line(rule, target, msg), status: "skipped", reason });
    };
    for (const { rule, msgs, reason } of plan) {
      if (!msgs.length) { skip(rule, rule.targets[0].title, group[0], reason ?? "Doesn't match", 1); continue; }
      const main = msgs.find((m) => m.text.trim()) ?? msgs[0];
      for (const target of rule.targets) {
        const fresh = msgs.filter((m) => {
          if (job && mode === "OFF") return true;
          if (known.sent.get(m.id)?.some((r) => r.target === target.id && (mode === "DESTINATION" || r.rule === rule.id))) return false;
          const file = fileId(m);
          return !(mode === "DESTINATION" && file && (known.files.get(target.id)?.has(file) || this.previewed.has(`${target.id}:${file}`)));
        });
        if (!fresh.length) { skip(rule, target.title, main, "Already sent there", 1); continue; }
        if (job?.dryRun) {
          job.sent += fresh.length;
          for (const m of fresh) {
            handled.add(m.id);
            known.sent.set(m.id, [...(known.sent.get(m.id) ?? []), { rule: rule.id, target: target.id, id: 0 }]);
            this.previewed.add(`${target.id}:${fileId(m)}`);
          }
          continue;
        }
        const items = this.compose(rule, fresh);
        if (!items.length) { skip(rule, target.title, main, "Nothing left after caption edits", 1); continue; }
        fresh.forEach((m) => handled.add(m.id));
        const salt = job && mode === "OFF" ? job.id : "";
        const keys = items.map((i) => `${rule.id}:${source.id}:${i.msg.id}:${target.id}:${salt}`);
        try {
          const ids = await this.sendWithRetry(source, target, items, rule, keys, job);
          const cmds: (string | number)[][] = items.map((i, n) => {
            const records = [...(known.sent.get(i.msg.id) ?? []), { rule: rule.id, target: target.id, id: ids[n] ?? 0 }];
            known.sent.set(i.msg.id, records);
            return ["HSET", `sent:${source.id}`, i.msg.id, encode(records)];
          });
          // Kept in every mode, so switching to "per destination" later already knows the past.
          for (const { msg } of items) {
            const file = fileId(msg);
            if (file) { known.files.get(target.id)?.add(file); cmds.push(["HSET", `files:${target.id}`, file, 1]); }
          }
          this.count("sent", items.length, rule);
          if (job) job.sent += items.length;
          this.logs.push({ ...line(rule, target.title, main, fresh.length - 1), status: "sent" });
          touched = true;
          if (rule.syncDeletes || (rule.syncEdits && rule.copyMode)) this.remember(source, items);
          await this.save(job, cmds);
        } catch (e) {
          if (isFatal(e)) throw e;
          this.count("failed", items.length, rule);
          this.state.rules[rule.id].error = (e as Error).message;
          if (job) job.failed += items.length;
          this.logs.push({ ...line(rule, target.title, main, fresh.length - 1), status: "failed", reason: (e as Error).message });
          touched = true;
        }
      }
    }
    if (job) { job.seen += group.length; job.skipped += group.length - handled.size; }
    advance();
    if (touched) await this.save(job);
  }

  /** Applies caption edits; drops text messages that end up empty. */
  private compose(rule: Rule, msgs: Msg[]): SendItem[] {
    const main = Math.max(0, msgs.findIndex((m) => m.text.trim()));
    return msgs
      .map((msg, i) => ({ msg, text: editCaption(rule, msg.text, msg.fileName, i !== main) }))
      .filter((i) => i.msg.kind !== "TEXT" || i.text.trim() !== "" || !hasEdits(rule));
  }

  private checkTime() { if (this.now() >= this.deadline) throw new Halt("time"); }

  /** The switch is re-read before every send, so turning it off takes effect mid-run. */
  private async checkpoint(job: Job | null) {
    this.checkTime();
    const [[power, ctl, current]] = await this.store.run(["MGET", "power", "jobctl", "job"]);
    if (power !== "1") throw new Halt("off");
    if (job && (ctl === "pause" || parse<Job | null>(current, null)?.id !== job.id)) throw new Halt("paused");
  }

  private async sendWithRetry(source: Chat, target: Chat, items: SendItem[], rule: Rule, keys: string[], job: Job | null) {
    for (let attempt = 0; ; attempt++) {
      const wait = this.lastSend + this.settings.minIntervalMs - this.now();
      if (wait > 0) {
        if (this.now() + wait >= this.deadline) throw new Halt("time");
        await this.sleep(wait);
      }
      await this.checkpoint(job);
      this.lastSend = this.now();
      try {
        return await this.tg.send(source, target, items, !rule.copyMode ? "forward" : items.some((i) => i.text !== i.msg.text) ? "edited" : "copy", keys);
      } catch (e) {
        if (isFatal(e) || attempt >= rule.maxRetries || (e as any).permanent) throw e;
        const backoff = Math.min(8000, 1000 * 2 ** attempt);
        if (this.now() + backoff >= this.deadline) throw e;
        await this.sleep(backoff);
      }
    }
  }

  private remember(source: Chat, items: SendItem[]) {
    const list = (this.state.recent[source.id] ??= []);
    for (const { msg } of items) if (!list.some((r) => r.id === msg.id)) list.push({ id: msg.id, edit: msg.editDate });
    list.splice(0, Math.max(0, list.length - RECENT));
  }

  /** Mirrors edits and deletions of the last 100 synced messages per source. */
  private async sync() {
    for (const [source, rules] of this.sources()) {
      const list = this.state.recent[source.id];
      if (!list?.length || !rules.some((r) => r.syncEdits || r.syncDeletes)) continue;
      this.checkTime();
      const current = await this.tg.byIds(source, list.map((r) => r.id));
      // Every message gone at once looks like lost access, not a clean-up. Don't delete on a guess.
      if (list.length >= 5 && current.every((m) => !m)) continue;
      const changed = list.map((r, i) => ({ r, msg: current[i] })).filter(({ r, msg }) => !msg || msg.editDate > r.edit);
      if (!changed.length) continue;
      const rows: (string | null)[] = (await this.store.run(["HMGET", `sent:${source.id}`, ...changed.map((c) => c.r.id)]))[0];
      for (let i = 0; i < changed.length; i++) {
        const { r, msg } = changed[i];
        for (const record of decode(rows[i])) {
          const rule = rules.find((x) => x.id === record.rule);
          const target = rule?.targets.find((t) => t.id === record.target);
          if (!rule || !target || !record.id) continue;
          if (msg ? !(rule.syncEdits && rule.copyMode) : !rule.syncDeletes) continue;
          await this.checkpoint(null);
          const line = { t: this.now(), rule: rule.name, route: `${source.title} → ${target.title}` };
          try {
            if (msg) {
              const text = editCaption(rule, msg.text, msg.fileName, !msg.text && !!msg.groupId);
              if (text || msg.kind !== "TEXT") await this.tg.edit(target, record.id, { msg, text });
            } else await this.tg.remove(target, [record.id]);
            this.logs.push({ ...line, status: "info", text: msg ? `Edit copied: ${preview(msg)}` : "Deletion copied" });
          } catch (e) {
            if (isFatal(e)) throw e;
            this.logs.push({ ...line, status: "failed", text: msg ? "Couldn't copy an edit" : "Couldn't copy a deletion", reason: (e as Error).message });
          }
        }
        if (msg) r.edit = msg.editDate; else list.splice(list.indexOf(r), 1);
      }
    }
  }

  /** Where "new messages only" starts: the last message already dealt with, by an import or live. */
  private newSince(id: string) {
    return this.state.missed[id]?.from ?? Math.max(this.state.backfilled[id] ?? 0, this.state.cursors[id] ?? 0);
  }

  private async backfill(job: Job) {
    for (;;) {
      await this.backfillSource(job);
      if (job.dryRun || !job.queue?.length) break;
      const next = job.queue.shift()!;
      Object.assign(job, { source: next.source, from: next.from, to: next.to, range: "RANGE", prepared: false, done: false, error: undefined });
    }
    if (!job.dryRun && !job.error) this.logs.push({ t: this.now(), status: "info", rule: "", route: job.source.title, text: `Import finished: ${job.sent} forwarded, ${job.skipped} skipped, ${job.failed} failed` });
  }

  private async backfillSource(job: Job) {
    const rules = this.rulesFor(job.source.id);
    const finish = (error?: string) => { job.done = true; job.error = error; };
    if (!rules.length) return finish("No active rule uses this source any more.");
    try {
      if (!job.prepared) {
        const latest = await this.tg.latestId(job.source);
        job.lo = job.range === "RANGE" ? Math.max(1, job.from) : job.range === "NEW" ? this.newSince(job.source.id) + 1
          : job.range === "LAST_N" ? await this.tg.nthNewestId(job.source, job.count) : 1;
        job.hi = job.range === "RANGE" && job.to ? Math.min(job.to, latest) : latest;
        job.cursor = job.order === "OLDEST" ? job.lo - 1 : job.hi + 1;
        job.prepared = true;
      }
      const oldest = job.order === "OLDEST";
      while (oldest ? job.cursor < job.hi : job.cursor > job.lo) {
        await this.checkJob(job);
        const page = oldest ? await this.tg.after(job.source, job.cursor) : await this.tg.before(job.source, job.cursor);
        if (!page.length) break;
        const inside = page.filter((m) => m.id >= job.lo && m.id <= job.hi);
        let groups = albums(inside);
        // An album cut by the page edge is handled whole with the next page.
        if (page.length === 100 && groups.length > 1) {
          if (oldest && groups.at(-1)![0].groupId && inside.at(-1) === page.at(-1)) groups.pop();
          else if (!oldest && groups[0][0].groupId && inside[0] === page[0]) groups.shift();
        }
        if (!groups.length) break;
        if (!oldest) groups = groups.reverse();
        const known = await this.known(job.source, inside, rules);
        for (const group of groups) {
          const plan = await this.plan(job.source, rules, group);
          await this.deliver(job.source, plan, group, known, job, () => { job.cursor = oldest ? group.at(-1)!.id : group[0].id; });
        }
      }
      finish();
      if (!job.dryRun && job.range !== "RANGE") this.state.backfilled[job.source.id] = Math.max(job.hi, this.state.backfilled[job.source.id] ?? 0);
      const gap = this.state.missed[job.source.id];
      if (!job.dryRun && gap && job.lo <= gap.from + 1 && job.hi >= (gap.to ?? 0)) delete this.state.missed[job.source.id];
    } catch (e) {
      if (isFatal(e)) throw e;
      finish((e as Error).message);
    }
  }

  private async checkJob(job: Job) {
    this.checkTime();
    const [[ctl, current]] = await this.store.run(["MGET", "jobctl", "job"]);
    if (ctl === "pause" || parse<Job | null>(current, null)?.id !== job.id) throw new Halt("paused");
  }
}

export type Opener = () => Promise<Telegram>;

/** One scheduled run. `connect` returns null when nobody is signed in to Telegram. */
export async function tick(store: Store, connect: (sealed: string) => Opener | null, options: TickOptions): Promise<string> {
  const now = options.now ?? Date.now;
  const [[power, stateText, tg, jobText, ctl]] = await store.run(["MGET", "power", "state", "tg", "job", "jobctl"], ...(options.scheduled ? [["SET", "beat", now()]] : []));
  const waiting = parse<Job | null>(jobText, null);
  const jobActive = !!waiting && !waiting.done && ctl !== "pause" && (power === "1" || waiting.dryRun);
  if (!tg) return "signed-out";
  if (power !== "1" && !jobActive) return "off";
  if (options.jobOnly && !jobActive) return "idle";
  if (parse<State>(stateText, emptyState()).pausedUntil > now()) return "waiting";
  const open = connect(tg);
  if (!open) return "signed-out";

  const done = await withLock(store, 0, async () => {
    // Read again under the lock: a previous run may just have moved the cursors.
    const [[p, rulesText, settingsText, s, j, fresh]] = await store.run(["MGET", "power", "rules", "settings", "state", "job", "fresh"]);
    const rules = parse<Rule[]>(rulesText, []);
    const job = parse<Job | null>(jobText ? j : null, null);
    const state = { ...emptyState(), ...parse<Partial<State>>(s, {}) };
    // `fresh` is set when the switch goes on without catch-up. Paused sources lose their place too,
    // so re-enabling a rule never releases a backlog.
    const active = new Set(rules.filter((r) => r.enabled).map((r) => r.source?.id));
    let moved = !!fresh;
    for (const id of Object.keys(state.cursors)) if (fresh || !active.has(id)) {
      if (active.has(id)) state.missed[id] ??= { from: state.cursors[id] };
      delete state.cursors[id]; moved = true;
    }
    for (const id of Object.keys(state.missed)) if (!active.has(id)) { delete state.missed[id]; moved = true; }
    if (moved) await store.run(["SET", "state", JSON.stringify(state)], ["DEL", "fresh"]);
    if (!active.size) return "idle";
    let client: Telegram | undefined;
    try {
      client = await open();
      await new Worker(store, client, rules, { ...DEFAULT_SETTINGS, ...parse<Partial<Settings>>(settingsText, {}) }, state,
        { ...options, jobOnly: options.jobOnly || p !== "1" }).run(jobActive ? job : null);
      return "ok";
    } catch (e) {
      const signedOut = e instanceof SignedOutError;
      state.lastError = (e as Error).message;
      state.lastRun = now();
      await store.run(["SET", "state", JSON.stringify(state)], ...(signedOut ? [["DEL", "tg"], ["SET", "power", "0"]] : []));
      return signedOut ? "signed-out" : "error";
    } finally { await client?.close(); }
  });
  return done ?? "busy";
}
