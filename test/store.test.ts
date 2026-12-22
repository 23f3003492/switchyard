import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eraseAll, MemoryStore, StoreError, Upstash } from "../lib/store.ts";
import { FakeTelegram } from "../lib/telegram-fake.ts";
import { tick } from "../lib/worker.ts";
import { newRule } from "../lib/types.ts";

// Speaks Upstash's REST protocol, so the production client is exercised over real HTTP.
const memory = new MemoryStore();
let broken = false;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const send = (code: number, data: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
  if (req.headers.authorization !== "Bearer t") return send(401, { error: "Unauthorized" });
  if (req.url !== "/multi-exec") return send(404, { error: "Not found" });
  if (broken) return send(500, { error: "down" });
  const out: unknown[] = [];
  for (const c of JSON.parse(body)) { try { out.push({ result: (await memory.run(c))[0] }); } catch (e) { out.push({ error: (e as Error).message }); } }
  send(200, out);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const store = new Upstash(url, "t");
after(() => { server.closeAllConnections(); server.close(); });

const S = { id: "-1001", title: "S", kind: "channel" as const }, A = { id: "-1002", title: "A", kind: "channel" as const };
const run = (tg: FakeTelegram) => tick(store, () => async () => tg, { budgetMs: 45_000 });

test("a full run works over the database protocol, and erasing leaves other apps' keys alone", async () => {
  await memory.run(["SET", "someone-elses", "keep"]);
  await store.run(["SET", "power", "1"], ["SET", "tg", "x"], ["SET", "settings", '{"minIntervalMs":0}'], ["SET", "rules", JSON.stringify([{ ...newRule(), id: "r", name: "R", source: S, targets: [A] }])]);
  const tg = new FakeTelegram();
  assert.equal(await run(tg), "ok"); tg.post(S.id, { text: "héllo → 🎬" }); await run(tg); await run(tg);
  assert.deepEqual(tg.sent.map((s) => s.texts), [["héllo → 🎬"]]);
  assert.equal((await store.run(["LRANGE", "logs", 0, 9]))[0].length, 1);
  assert.deepEqual((await store.run(["GET", "lock"]))[0], null, "lock released");
  assert.ok([...memory.data.keys()].every((k) => k.startsWith("switchyard:") || k === "someone-elses"));
  await eraseAll(store); assert.deepEqual([...memory.data.keys()], ["someone-elses"]);
});

test("a database failure after sending stops the run and repeats the message under the same key", async () => {
  await store.run(["SET", "power", "1"], ["SET", "tg", "x"], ["SET", "settings", '{"minIntervalMs":0}'], ["SET", "rules", JSON.stringify([{ ...newRule(), id: "r", name: "R", source: S, targets: [A] }])]);
  const tg = new FakeTelegram(); await run(tg);
  tg.post(S.id, { text: "a" }); tg.post(S.id, { text: "b" });
  tg.onSend = () => { broken = true; };
  await assert.rejects(run(tg), StoreError); assert.equal(tg.sent.length, 1);
  broken = false; tg.onSend = undefined; await store.run(["DEL", "lock"]); await run(tg);
  assert.deepEqual(tg.sent.map((s) => s.texts[0]), ["a", "a", "b"]); assert.deepEqual(tg.sent[0].keys, tg.sent[1].keys);
});

test("wrong credentials are reported as a database error", async () => {
  await assert.rejects(new Upstash(url, "wrong").run(["GET", "x"]), /Unauthorized/);
  await assert.rejects(new Upstash("http://127.0.0.1:1", "t").run(["GET", "x"]), StoreError);
});
