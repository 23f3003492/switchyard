// Minimal Redis client. Uses Upstash's REST API, or memory when running locally without a database.
type Command = (string | number)[];
export interface Store { run(...commands: Command[]): Promise<any[]>; persistent: boolean }

/** The database couldn't be reached or refused a command. */
export class StoreError extends Error {}

const PREFIX = "switchyard:"; // people may connect a database that other apps use too
function prefixed([name, ...args]: Command): Command {
  const add = (k: string | number) => PREFIX + k;
  if (name === "MGET" || name === "DEL") return [name, ...args.map(add)];
  if (name === "EVAL") return [name, args[0], args[1], add(args[2]), ...args.slice(3)];
  if (name === "SCAN") return [name, ...args.map((a, i) => (args[i - 1] === "MATCH" ? add(a) : a))];
  return [name, add(args[0]), ...args.slice(1)];
}

/** Deletes everything this app has stored and nothing else. */
export async function eraseAll(store: Store) {
  let cursor = "0";
  do {
    const [[next, keys]] = await store.run(["SCAN", cursor, "MATCH", "*", "COUNT", 500]);
    cursor = String(next);
    if (keys.length) await store.run(["DEL", ...keys.map((k: string) => (k.startsWith(PREFIX) ? k.slice(PREFIX.length) : k))]);
  } while (cursor !== "0");
}

export class Upstash implements Store {
  persistent = true;
  private url: string;
  private token: string;
  constructor(url: string, token: string) { this.url = url.replace(/\/$/, ""); this.token = token; }
  async run(...commands: Command[]) {
    if (!commands.length) return [];
    const res = await fetch(`${this.url}/multi-exec`, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands.map(prefixed)),
    }).catch(() => { throw new StoreError("Database error: no answer"); });
    const body: any = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(body)) throw new StoreError(`Database error: ${body?.error ?? res.status}`);
    const bad = body.find((r) => r.error);
    if (bad) throw new StoreError(`Database error: ${bad.error}`);
    return body.map((r) => r.result);
  }
}

const UNLOCK = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";
export const unlockCommand = (key: string, token: string): Command => ["EVAL", UNLOCK, 1, key, token];

export class MemoryStore implements Store {
  persistent = false;
  data = new Map<string, any>();
  expires = new Map<string, number>();
  private live(key: string) {
    if ((this.expires.get(key) ?? Infinity) <= Date.now()) { this.data.delete(key); this.expires.delete(key); }
    return this.data.get(key);
  }
  async run(...commands: Command[]) { return commands.map((c) => this.one(c)); }
  private one([name, ...args]: Command): any {
    const [key, ...rest] = args.map(String);
    const value = this.live(key);
    switch (name) {
      case "GET": return value ?? null;
      case "MGET": return [key, ...rest].map((k) => this.live(k) ?? null);
      case "SET": {
        if (rest.includes("NX") && value !== undefined) return null;
        this.data.set(key, rest[0]); this.expires.delete(key);
        const ex = rest.indexOf("EX", 1);
        if (ex > 0) this.expires.set(key, Date.now() + Number(rest[ex + 1]) * 1000);
        return "OK";
      }
      case "DEL": for (const k of [key, ...rest]) this.data.delete(k); return 1;
      case "INCR": { const n = Number(value ?? 0) + 1; this.data.set(key, String(n)); return n; }
      case "EXPIRE": this.expires.set(key, Date.now() + Number(rest[0]) * 1000); return 1;
      case "HSET": { const h = value ?? new Map(); for (let i = 0; i < rest.length; i += 2) h.set(rest[i], rest[i + 1]); this.data.set(key, h); return 1; }
      case "HMGET": return rest.map((f) => value?.get(f) ?? null);
      case "HDEL": for (const f of rest) value?.delete(f); return 1;
      case "LPUSH": this.data.set(key, [...rest.reverse(), ...(value ?? [])]); return 1;
      case "LTRIM": this.data.set(key, (value ?? []).slice(Number(rest[0]), Number(rest[1]) + 1)); return "OK";
      case "LRANGE": return (value ?? []).slice(Number(rest[0]), Number(rest[1]) + 1);
      case "SCAN": return ["0", [...this.data.keys()].filter((k) => this.live(k) !== undefined && k.startsWith(rest[1].replace("*", "")))];
      case "EVAL": { const [, lock, token] = rest; if (this.live(lock) !== token) return 0; this.data.delete(lock); return 1; }
      default: throw new Error(`MemoryStore: ${name} not supported`);
    }
  }
}

/** Null when a deployed app has no database connected yet. */
export function getStore(): Store | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return new Upstash(url, token);
  if (process.env.VERCEL) return null;
  const g = globalThis as any;
  return (g.__switchyardStore ??= new MemoryStore());
}

export const parse = <T>(value: any, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  return typeof value === "string" ? JSON.parse(value) : value;
};
