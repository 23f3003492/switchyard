import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../lib/store.ts";
import { FakeTelegram } from "../lib/telegram-fake.ts";
import { FloodError, SignedOutError } from "../lib/telegram-api.ts";
import { tick } from "../lib/worker.ts";
import { newRule, type Chat, type Job, type Rule, type Settings } from "../lib/types.ts";

const S: Chat = { id: "-1001", title: "Src", kind: "channel" }, A: Chat = { id: "-1002", title: "A", kind: "channel" }, B: Chat = { id: "-1003", title: "B", kind: "channel" };
const rule = (r: Partial<Rule> = {}): Rule => ({ ...newRule(), id: "r1", name: "R", source: S, targets: [A], ...r });

async function setup(rules: Rule[], settings: Partial<Settings> = {}) {
  const store = new MemoryStore(), tg = new FakeTelegram();
  let clock = Date.now();
  await store.run(["SET", "power", "1"], ["SET", "rules", JSON.stringify(rules)], ["SET", "settings", JSON.stringify(settings)], ["SET", "tg", "x"]);
  const run = (budgetMs = 45000, jobOnly = false) => tick(store, () => async () => tg, { budgetMs, jobOnly, now: () => clock, sleep: async (ms) => { clock += ms; } });
  const get = async (k: string) => JSON.parse((await store.run(["GET", k]))[0] ?? "null");
  const logs = async () => (await store.run(["LRANGE", "logs", 0, 99]))[0].map((l: string) => JSON.parse(l));
  const job = async (j: Partial<Job> = {}) => { await store.run(["SET", "jobctl", "run"], ["SET", "job", JSON.stringify({ id: "j1", source: S, dryRun: false, range: "ALL", count: 0, from: 0, to: 0, order: "OLDEST", prepared: false, lo: 0, hi: 0, cursor: 0, seen: 0, sent: 0, skipped: 0, failed: 0, done: false, createdAt: 0, ...j })]); };
  return { store, tg, run, get, logs, job, forward: (ms: number) => { clock += ms; } };
}
const texts = (tg: FakeTelegram) => tg.sent.flatMap((s) => s.texts);

test("starts from now, then forwards each new message once", async () => {
  const x = await setup([rule({ targets: [A, B] })]);
  x.tg.post(S.id, { text: "old" }); await x.run(); assert.equal(x.tg.sent.length, 0);
  x.tg.post(S.id, { text: "new" }); await x.run(); await x.run();
  assert.deepEqual(x.tg.sent.map((s) => s.to), [A.id, B.id]);
  assert.equal((await x.get("state")).rules.r1.sent, 2);
});

test("power off sends nothing, even in the middle of a run", async () => {
  const x = await setup([rule()]);
  await x.run(); for (const t of ["1", "2", "3"]) x.tg.post(S.id, { text: t });
  x.tg.onSend = () => void x.store.run(["SET", "power", "0"]);
  await x.run(); assert.deepEqual(texts(x.tg), ["1"]);
  assert.equal(await x.run(), "off"); assert.equal(x.tg.sent.length, 1);
  x.tg.onSend = undefined; await x.store.run(["SET", "power", "1"]); await x.run();
  assert.deepEqual(texts(x.tg), ["1", "2", "3"]);
});

test("time budget stops cleanly and the next run continues", async () => {
  const x = await setup([rule()], { minIntervalMs: 1000 });
  await x.run(); for (let i = 0; i < 10; i++) x.tg.post(S.id, { text: String(i) });
  await x.run(3500); const first = x.tg.sent.length; assert.ok(first > 0 && first < 10);
  await x.run(); assert.deepEqual(texts(x.tg), [..."0123456789"]);
});

test("flood wait pauses without losing or repeating messages", async () => {
  const x = await setup([rule({ targets: [A, B] })]);
  await x.run(); x.tg.post(S.id, { text: "m" });
  const send = x.tg.send.bind(x.tg); let n = 0;
  x.tg.send = async (...a) => { if (++n === 2) throw new FloodError(300); return send(...a); };
  await x.run(); assert.equal(x.tg.sent.length, 1);
  assert.equal(await x.run(), "waiting"); x.forward(310_000); await x.run();
  assert.deepEqual(x.tg.sent.map((s) => s.to), [A.id, B.id]);
});

test("retries reuse the same key, then record a failure and move on", async () => {
  const x = await setup([rule({ maxRetries: 1 })]);
  await x.run(); x.tg.post(S.id, { text: "a" }); x.tg.post(S.id, { text: "b" });
  x.tg.failures = [new Error("nope"), new Error("nope"), new Error("nope")];
  await x.run(); assert.deepEqual(texts(x.tg), ["b"]);
  assert.equal((await x.logs()).filter((l: any) => l.status === "failed").length, 1);
});

test("albums stay together, with header on one caption", async () => {
  const x = await setup([rule({ copyMode: true, headerText: "H", keywordInclude: "trip" })]);
  await x.run();
  for (const text of ["my trip", "", ""]) x.tg.post(S.id, { kind: "PHOTO", groupId: "g", text });
  await x.run(); assert.equal(x.tg.sent.length, 1); assert.deepEqual(x.tg.sent[0].texts, ["H\nmy trip", "", ""]);
});

test("rule delay holds messages in order", async () => {
  const x = await setup([rule({ delaySeconds: 60 })]);
  await x.run(); x.tg.post(S.id, { text: "a" }); await x.run(); assert.equal(x.tg.sent.length, 0);
  x.forward(62_000); await x.run(); assert.equal(x.tg.sent.length, 1);
});

test("duplicate protection per destination spots the same file from another source", async () => {
  const S2: Chat = { id: "-1009", title: "S2", kind: "channel" };
  const x = await setup([rule(), rule({ id: "r2", source: S2 })], { dedupe: "DESTINATION" });
  await x.run(); x.tg.post(S.id, { kind: "VIDEO", mediaId: "77" }); x.tg.post(S2.id, { kind: "VIDEO", mediaId: "77" });
  await x.run(); assert.equal(x.tg.sent.length, 1);
});

test("edits and deletions are mirrored; losing access deletes nothing", async () => {
  const x = await setup([rule({ copyMode: true, syncEdits: true, syncDeletes: true, footerText: "F" })]);
  await x.run(); for (let i = 0; i < 6; i++) x.tg.post(S.id, { text: `m${i}` });
  await x.run(); const ids = x.tg.sent.map((s) => s.ids[0]);
  const list = x.tg.messages.get(S.id)!;
  x.tg.messages.set(S.id, list.filter((m) => m.id !== 1).map((m) => (m.id === 2 ? { ...m, text: "changed", editDate: 5 } : m)));
  await x.run(); await x.run();
  assert.deepEqual(x.tg.removed, [{ to: A.id, ids: [ids[0]] }]); assert.deepEqual(x.tg.edits, [{ to: A.id, id: ids[1], text: "changed\nF" }]);
  x.tg.messages.set(S.id, []); await x.run(); assert.equal(x.tg.removed.length, 1);
});

test("backfill covers everything once, in either order, across pages and albums", async () => {
  for (const order of ["OLDEST", "NEWEST"] as const) {
    const x = await setup([rule({ keywordExclude: "skip" })], { minIntervalMs: 0 });
    for (let i = 1; i <= 250; i++) x.tg.post(S.id, { text: i % 10 ? `m${i}` : "skip", groupId: i >= 95 && i <= 104 ? "g" : i >= 148 && i <= 155 ? "h" : undefined, kind: "PHOTO" });
    await x.job({ order }); await x.run();
    const j: Job = await x.get("job");
    assert.equal(j.done, true); assert.equal(j.seen, 250, order); assert.equal(j.sent, 225); assert.equal(j.skipped, 25);
    assert.equal(new Set(texts(x.tg)).size, 225); assert.equal(texts(x.tg)[0], order === "OLDEST" ? "m1" : "m249");
    assert.ok(x.tg.sent.some((s) => s.texts.includes("m99") && s.texts.includes("m101")), `${order} album whole`);
    await x.job({ order }); await x.run(); assert.equal(texts(x.tg).length, 225, "second import sends nothing new");
  }
});

test("backfill ranges, preview, pause and resume", async () => {
  const x = await setup([rule()], { minIntervalMs: 1000 });
  for (let i = 1; i <= 20; i++) x.tg.post(S.id, { text: `m${i}` });
  await x.store.run(["SET", "power", "0"]);
  await x.job({ dryRun: true, range: "LAST_N", count: 5 }); await x.run(45000, true);
  assert.equal((await x.get("job")).sent, 5); assert.equal(x.tg.sent.length, 0);
  await x.store.run(["SET", "power", "1"]);
  await x.job({ range: "RANGE", from: 4, to: 9 });
  x.tg.onSend = () => { if (x.tg.sent.length === 2) void x.store.run(["SET", "jobctl", "pause"]); };
  await x.run(45000, true); assert.deepEqual(texts(x.tg), ["m4", "m5"]);
  await x.store.run(["SET", "jobctl", "run"]); await x.run(45000, true);
  assert.deepEqual(texts(x.tg), ["m4", "m5", "m6", "m7", "m8", "m9"]);
  await x.job({ range: "ALL" }); await x.run(); assert.equal(texts(x.tg).length, 20);
  x.tg.post(S.id, { text: "m21" }); await x.job({ range: "NEW" }); await x.run(45000, true); assert.equal((await x.get("job")).seen, 1);
});

test("overlapping runs are refused and a revoked login turns the switch off", async () => {
  const x = await setup([rule()]); await x.store.run(["SET", "lock", "other"]);
  assert.equal(await x.run(), "busy"); await x.store.run(["DEL", "lock"]);
  await x.run(); x.tg.post(S.id, {}); x.tg.failures = [new SignedOutError()];
  assert.equal(await x.run(), "signed-out");
  assert.deepEqual((await x.store.run(["MGET", "power", "tg"]))[0], ["0", null]);
});

test("a paused rule or a fresh switch-on doesn't release a backlog", async () => {
  const x = await setup([rule()]); await x.run();
  await x.store.run(["SET", "rules", JSON.stringify([rule({ enabled: false })])]);
  x.tg.post(S.id, { text: "while paused" }); await x.run();
  await x.store.run(["SET", "rules", JSON.stringify([rule()])]); await x.run(); await x.run(); assert.equal(x.tg.sent.length, 0);
  x.tg.post(S.id, { text: "while off" }); await x.store.run(["SET", "fresh", "1"]); await x.run(); assert.equal(x.tg.sent.length, 0);
  x.tg.post(S.id, { text: "live" }); await x.run(); assert.deepEqual(texts(x.tg), ["live"]);
});

test("per rule, only the same message counts as a repeat", async () => {
  const x = await setup([rule()]); await x.run();
  x.tg.post(S.id, { kind: "VIDEO", mediaId: "7" }); x.tg.post(S.id, { kind: "VIDEO", mediaId: "7" }); await x.run(); assert.equal(x.tg.sent.length, 2);
  await x.job(); await x.run(); assert.equal(x.tg.sent.length, 2, "importing the same history sends nothing again");
  await x.store.run(["SET", "settings", JSON.stringify({ dedupe: "OFF" })]); await x.job(); await x.run(); assert.equal(x.tg.sent.length, 4);
});

test("errors Telegram won't change its mind about aren't retried", async () => {
  const x = await setup([rule({ maxRetries: 5 })]); await x.run(); x.tg.post(S.id, { text: "a" });
  const no: any = new Error("forbidden"); no.permanent = true; x.tg.failures = [no, no]; await x.run();
  assert.equal(x.tg.failures.length, 1); assert.equal((await x.get("state")).rules.r1.error, "forbidden");
});

test("posts missed while off are offered, then caught up across channels", async () => {
  const S2: Chat = { id: "-1009", title: "S2", kind: "channel" };
  const x = await setup([rule(), rule({ id: "r2", source: S2 })]); await x.run();
  x.tg.post(S.id, { text: "m1" }); x.tg.post(S.id, { text: "m2" }); x.tg.post(S2.id, { text: "n1" });
  await x.store.run(["SET", "fresh", "1"]); await x.run(); assert.equal(x.tg.sent.length, 0);
  const { missed } = await x.get("state"); assert.deepEqual(missed, { [S.id]: { from: 0, to: 2 }, [S2.id]: { from: 0, to: 1 } });
  await x.job({ range: "RANGE", from: 1, to: 2, queue: [{ source: S2, from: 1, to: 1 }] }); await x.run();
  assert.deepEqual(texts(x.tg), ["m1", "m2", "n1"]); assert.deepEqual((await x.get("state")).missed, {}); assert.equal((await x.get("job")).done, true);
});

test("a preview counts exactly what the backfill then sends, with repeats across pages", async () => {
  for (const dedupe of ["RULE", "DESTINATION"] as const) {
    const x = await setup([rule({ targets: [A, B] }), rule({ id: "r2", targets: [B] })], { minIntervalMs: 0, dedupe });
    for (let i = 0; i < 250; i++) x.tg.post(S.id, { kind: "VIDEO", mediaId: `f${i % 120}` });
    await x.job({ dryRun: true }); await x.run(); const preview = (await x.get("job")).sent;
    await x.job(); await x.run(); assert.equal((await x.get("job")).sent, preview);
    assert.equal(preview, dedupe === "RULE" ? 750 : 240);
  }
});
