import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { authConfigured, cookieOk, cronToken, cronTokenOk, makeCookie, passwordOk, seal, unseal } from "@/lib/auth";
import { eraseAll, getStore, parse, type Store } from "@/lib/store";
import type { Credentials } from "@/lib/telegram-api";
import { demoTelegram } from "@/lib/telegram-fake";
import { DEFAULT_SETTINGS, emptyState, normalizeRule, ruleProblem, type Chat, type Job, type Rule, type Settings, type State } from "@/lib/types";
import { tick, withLock, type Opener } from "@/lib/worker";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const demo = () => process.env.SWITCHYARD_DEMO === "1" && !process.env.VERCEL;
// Loaded only when needed: it is by far the heaviest module, and most requests never touch Telegram.
const real = () => import("@/lib/telegram");

class Refusal extends Error { status: number; constructor(message: string, status = 400) { super(message); this.status = status; } }
const json = (data: unknown, init?: ResponseInit) => Response.json(data, { ...init, headers: { "Cache-Control": "no-store", ...init?.headers } });

function connect(sealed: string): Opener | null {
  if (demo()) return async () => demoTelegram();
  const cred = unseal<Credentials>(sealed);
  return cred?.stage === "ready" ? async () => (await real()).openTelegram(cred) : null;
}

async function runTick(store: Store, o: { jobOnly?: boolean; scheduled?: boolean } = {}) {
  if (demo()) await store.run(["SET", "tg", "demo"]);
  return tick(store, connect, { budgetMs: o.jobOnly ? 20_000 : 40_000, ...o });
}

async function locked<T>(store: Store, work: () => Promise<T>): Promise<T> {
  const result = await withLock(store, 25_000, async () => ({ value: await work() }));
  if (!result) throw new Refusal("Forwarding is busy right now. Try again in a minute.", 409);
  return result.value;
}

const readRules = async (store: Store) => parse<Rule[]>((await store.run(["GET", "rules"]))[0], []);
const writeRules = (store: Store, rules: Rule[]) => store.run(["SET", "rules", JSON.stringify(rules)]);

/** Fills in the access hash the browser may not have (imports, older rules). */
async function withHashes(store: Store, rules: Rule[]): Promise<Rule[]> {
  const chats = new Map(parse<Chat[]>((await store.run(["GET", "chats"]))[0], []).map((c) => [c.id, c]));
  const fill = (c: Chat): Chat => { const k = chats.get(c.id); return k ? { id: k.id, title: k.title, kind: k.kind, hash: k.hash } : c; };
  return rules.map((r) => ({ ...r, source: r.source && fill(r.source), targets: r.targets.map(fill) }));
}

async function fullState(store: Store) {
  const [[power, settings, rules, state, tg, job, ctl, beat], logs] = await store.run(
    ["MGET", "power", "settings", "rules", "state", "tg", "job", "jobctl", "beat"], ["LRANGE", "logs", 0, 299]);
  const cred = demo() ? ({ stage: "ready", me: "Demo account" } as Credentials) : unseal<Credentials>(tg);
  const s = { ...emptyState(), ...parse<Partial<State>>(state, {}) };
  return {
    status: "ok", demo: demo(), power: power === "1",
    settings: { ...DEFAULT_SETTINGS, ...parse<Partial<Settings>>(settings, {}) },
    rules: parse<Rule[]>(rules, []), logs: logs.map((l: any) => parse(l, null)),
    stats: { rules: s.rules, days: s.days }, lastRun: s.lastRun, lastError: s.lastError, pausedUntil: s.pausedUntil,
    missed: Object.entries(s.missed).filter(([, g]) => g.to && g.to > g.from).map(([id]) => id),
    beat: Number(beat ?? 0), job: parse<Job | null>(job, null), jobPaused: ctl === "pause",
    telegram: cred ? { stage: cred.stage, me: cred.me, phone: cred.phone, hint: cred.hint, viaApp: cred.viaApp, qr: cred.qr } : { stage: "none" },
    cronPath: `/api/cron?token=${cronToken()}`,
  };
}

const int = (v: unknown, lo: number, hi: number, fallback: number) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : fallback);

function checkApi(id: number, hash: string) {
  if (!Number.isInteger(id) || id <= 0) throw new Refusal("The API ID is a number, like 1234567.");
  if (!/^[0-9a-f]{32}$/i.test(hash)) throw new Refusal("The API hash is 32 letters and digits.");
}

const actions: Record<string, (store: Store, body: any) => Promise<unknown>> = {
  async power(store, { on }) {
    const [[was, settings]] = await store.run(["MGET", "power", "settings"]);
    const fresh = on === true && was !== "1" && !parse<Partial<Settings>>(settings, {}).catchUp;
    await store.run(["SET", "power", on === true ? "1" : "0"], ...(fresh ? [["SET", "fresh", "1"]] : []));
    return { power: on === true };
  },

  async settings(store, body) {
    const current = { ...DEFAULT_SETTINGS, ...parse<Partial<Settings>>((await store.run(["GET", "settings"]))[0], {}) };
    const next: Settings = {
      catchUp: body.catchUp ?? current.catchUp,
      dedupe: ["RULE", "DESTINATION", "OFF"].includes(body.dedupe) ? body.dedupe : current.dedupe,
      minIntervalMs: int(body.minIntervalMs, 300, 30_000, current.minIntervalMs),
      globalDelaySeconds: int(body.globalDelaySeconds, 0, 600, current.globalDelaySeconds),
      timeZone: typeof body.timeZone === "string" ? body.timeZone.slice(0, 60) : current.timeZone,
    };
    await store.run(["SET", "settings", JSON.stringify(next)]);
    return next;
  },

  async "rules/save"(store, body) {
    const rule = normalizeRule(body);
    const problem = ruleProblem(rule);
    if (problem) throw new Refusal(problem);
    const rules = await readRules(store);
    const [filled] = await withHashes(store, [rule]);
    const at = rules.findIndex((r) => r.id === rule.id);
    if (at >= 0) rules[at] = filled; else rules.push({ ...filled, id: randomUUID().slice(0, 8) });
    await writeRules(store, rules);
    return at >= 0 ? rules[at] : rules.at(-1);
  },
  async "rules/toggle"(store, { id, enabled }) {
    const rules = await readRules(store);
    const rule = rules.find((r) => r.id === id);
    if (!rule) throw new Refusal("That rule no longer exists.", 404);
    if (enabled && ruleProblem(rule)) throw new Refusal(ruleProblem(rule)!);
    rule.enabled = enabled === true;
    await writeRules(store, rules);
    return rule;
  },
  async "rules/delete"(store, { id }) {
    await writeRules(store, (await readRules(store)).filter((r) => r.id !== id));
    return {};
  },
  async "rules/duplicate"(store, { id }) {
    const rules = await readRules(store);
    const rule = rules.find((r) => r.id === id);
    if (!rule) throw new Refusal("That rule no longer exists.", 404);
    const copy = { ...rule, id: randomUUID().slice(0, 8), name: `${rule.name} (copy)`, enabled: false };
    await writeRules(store, [...rules, copy]);
    return copy;
  },
  async "rules/import"(store, body) {
    if (!Array.isArray(body?.rules) || !body.rules.length || body.rules.length > 200) throw new Refusal("This file doesn't contain any rules.");
    const added = (await withHashes(store, body.rules.map(normalizeRule))).map((r) => ({
      ...r, id: randomUUID().slice(0, 8), name: r.name || "Imported rule", enabled: r.enabled && !ruleProblem(r),
    }));
    await writeRules(store, [...(await readRules(store)), ...added]);
    return { added: added.length, incomplete: added.filter((r) => ruleProblem(r)).length };
  },

  async chats(store, { refresh }) {
    const [cached, tg] = (await store.run(["MGET", "chats", "tg"]))[0];
    if (cached && !refresh) return parse<Chat[]>(cached, []);
    const open = connect(tg ?? "");
    if (!open) throw new Refusal("Sign in to Telegram first.");
    const chats = await locked(store, async () => { const t = await open(); try { return await t.chats(); } finally { await t.close(); } });
    await store.run(["SET", "chats", JSON.stringify(chats)]);
    return chats;
  },

  async "chats/find"(store, { query }) {
    const [cached, tg] = (await store.run(["MGET", "chats", "tg"]))[0];
    const open = connect(tg ?? "");
    if (!open) throw new Refusal("Sign in to Telegram first.");
    const q = String(query ?? "").trim();
    let known = parse<Chat[]>(cached, []);
    const chat = await locked(store, async () => {
      const t = await open();
      try {
        if (!/^-?\d+$/.test(q)) return await t.find(q);
        known = await t.chats();
        return known.find((c) => c.id === q || c.id === `-100${q}`) ?? null;
      } finally { await t.close(); }
    });
    if (!chat) throw new Refusal("No chat found. Private chats only show up if you're a member.", 404);
    await store.run(["SET", "chats", JSON.stringify([chat, ...known.filter((c) => c.id !== chat.id)])]);
    return chat;
  },

  async "telegram/qr"(store, { apiId, apiHash }) {
    const old = unseal<Credentials>((await store.run(["GET", "tg"]))[0]);
    if (old?.stage === "ready" || old?.stage === "password") return {};
    const again = old?.stage === "qr" && !apiId ? old : null;
    const id = again?.apiId ?? Number(String(apiId ?? "").trim()), hash = again?.apiHash ?? String(apiHash ?? "").trim();
    checkApi(id, hash);
    const cred = await locked(store, async () => (await real()).qrLogin(id, hash, again?.session ?? ""));
    await store.run(["SET", "tg", seal(cred)]);
    return {};
  },
  async "telegram/start"(store, { apiId, apiHash, phone }) {
    const id = Number(String(apiId ?? "").trim()), hash = String(apiHash ?? "").trim(), number = String(phone ?? "").replace(/[\s()-]/g, "");
    checkApi(id, hash);
    if (!/^\+\d{7,15}$/.test(number)) throw new Refusal("Write the phone number with its country code, like +91…");
    const cred = await locked(store, async () => (await real()).startLogin(id, hash, number));
    await store.run(["SET", "tg", seal(cred)]);
    return {};
  },
  async "telegram/code"(store, { code }) {
    const cred = unseal<Credentials>((await store.run(["GET", "tg"]))[0]);
    if (cred?.stage !== "code") throw new Refusal("Start the sign-in again.");
    const next = await locked(store, async () => (await real()).submitCode(cred, String(code ?? "").replace(/\D/g, "")));
    await store.run(["SET", "tg", seal(next)]);
    return {};
  },
  async "telegram/password"(store, { password }) {
    const cred = unseal<Credentials>((await store.run(["GET", "tg"]))[0]);
    if (cred?.stage !== "password") throw new Refusal("Start the sign-in again.");
    const next = await locked(store, async () => (await real()).submitPassword(cred, String(password ?? "")));
    await store.run(["SET", "tg", seal(next)]);
    return {};
  },
  async "telegram/logout"(store) {
    const cred = unseal<Credentials>((await store.run(["GET", "tg"]))[0]);
    await store.run(["SET", "power", "0"]);
    let ended = true;
    if (cred?.stage === "ready") ended = await locked(store, async () => (await real()).endLogin(cred)).then(() => true, () => false);
    await store.run(["DEL", "tg", "chats"]);
    return { ended };
  },

  /** Ends the Telegram login and deletes everything stored. */
  async erase(store) {
    const { ended } = (await actions["telegram/logout"](store, {})) as { ended: boolean };
    await eraseAll(store);
    return { ended };
  },

  async "job/start"(store, b) {
    const rules = await readRules(store);
    const source = rules.find((r) => r.enabled && r.source?.id === b.sourceId)?.source;
    if (!source) throw new Refusal("Turn on a rule for this chat first.");
    const job: Job = {
      id: randomUUID().slice(0, 8), source, dryRun: b.dryRun === true,
      range: ["ALL", "LAST_N", "NEW", "RANGE"].includes(b.range) ? b.range : "LAST_N",
      count: int(b.count, 1, 100_000, 200), from: int(b.from, 0, 2 ** 31, 0), to: int(b.to, 0, 2 ** 31, 0),
      order: b.order === "NEWEST" ? "NEWEST" : "OLDEST", prepared: false, lo: 0, hi: 0, cursor: 0,
      seen: 0, sent: 0, skipped: 0, failed: 0, done: false, createdAt: Date.now(),
    };
    if (job.range === "RANGE" && job.to && job.from > job.to) throw new Refusal("The first message comes after the last one.");
    await store.run(["SET", "job", JSON.stringify(job)], ["SET", "jobctl", "run"]);
    return job;
  },
  async "job/catchup"(store) {
    const [rulesText, stateText] = (await store.run(["MGET", "rules", "state"]))[0];
    const missed = parse<Partial<State>>(stateText, {}).missed ?? {};
    const sources = new Map(parse<Rule[]>(rulesText, []).filter((r) => r.enabled && r.source).map((r) => [r.source!.id, r.source!]));
    const queue = Object.entries(missed).flatMap(([id, g]) => (g.to && sources.has(id) ? [{ source: sources.get(id)!, from: g.from + 1, to: g.to }] : []));
    if (!queue.length) throw new Refusal("Nothing was missed.");
    const first = queue.shift()!;
    const job: Job = {
      id: randomUUID().slice(0, 8), ...first, queue, dryRun: false, range: "RANGE", count: 0, order: "OLDEST", prepared: false,
      lo: 0, hi: 0, cursor: 0, seen: 0, sent: 0, skipped: 0, failed: 0, done: false, createdAt: Date.now(),
    };
    await store.run(["SET", "job", JSON.stringify(job)], ["SET", "jobctl", "run"]);
    return job;
  },
  async "job/control"(store, { action }) {
    if (action === "discard") await store.run(["DEL", "job", "jobctl"]);
    else await store.run(["SET", "jobctl", action === "pause" ? "pause" : "run"]);
    return {};
  },
  async "job/step"(store) { return { result: await runTick(store, { jobOnly: true }) }; },

  async tick(store) { return { result: await runTick(store) }; },
  async "logs/clear"(store) { await store.run(["DEL", "logs"]); return {}; },
};

async function login(store: Store, req: Request) {
  const key = `fails:${req.headers.get("x-real-ip") ?? "local"}`;
  const { password } = await req.json().catch(() => ({}));
  const [fails] = await store.run(["GET", key]);
  if (Number(fails ?? 0) >= 8) throw new Refusal("Too many wrong passwords. Wait 10 minutes.", 429);
  if (!passwordOk(password)) {
    await store.run(["INCR", key], ["EXPIRE", key, 600]);
    throw new Refusal("Wrong password.", 401);
  }
  return json({}, { headers: { "Set-Cookie": makeCookie() } });
}

async function handle(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join("/");
  try {
    const store = getStore();
    if (!store || !authConfigured()) {
      const missing = [!authConfigured() && "secrets", !store && "database"].filter(Boolean);
      return json({ status: "setup", missing, error: "Setup isn't finished." }, { status: path === "state" ? 200 : 503 });
    }
    if (path === "cron") {
      const token = new URL(req.url).searchParams.get("token") ?? req.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
      if (!cronTokenOk(token)) return json({ error: "Bad token" }, { status: 401 });
      // Answer at once: schedulers give up after 30 seconds, while a busy run can take longer.
      after(async () => { await runTick(store, { scheduled: true }).catch((e) => console.error("tick failed:", e?.message)); });
      return json({ ok: true });
    }
    if (path === "login" && req.method === "POST") return await login(store, req);
    if (path === "logout" && req.method === "POST") return json({}, { headers: { "Set-Cookie": makeCookie(true) } });
    if (!cookieOk(req.headers.get("cookie"))) return json({ status: "locked", error: "Enter your password." }, { status: path === "state" ? 200 : 401 });
    if (path === "state" && req.method === "GET") return json(await fullState(store));
    const action = Object.hasOwn(actions, path) ? actions[path] : undefined;
    if (!action || req.method !== "POST") return json({ error: "Not found" }, { status: 404 });
    return json(await action(store, await req.json().catch(() => ({}))));
  } catch (e: any) {
    if (e instanceof Refusal) return json({ error: e.message }, { status: e.status });
    console.error(path, e?.message);
    return json({ error: e?.message || "Something went wrong." }, { status: 500 });
  }
}
export { handle as GET, handle as POST };
