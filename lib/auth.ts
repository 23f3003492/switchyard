import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SESSION_DAYS = 90;
export const COOKIE = "switchyard";

const secret = () => process.env.APP_SECRET ?? "";
export const authConfigured = () => secret().length >= 16 && (process.env.APP_PASSWORD ?? "").length >= 8;
const sign = (text: string) => createHmac("sha256", secret()).update(text).digest("base64url");
const same = (a: string, b: string) => {
  const x = createHmac("sha256", "cmp").update(a).digest(), y = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(x, y);
};

export const passwordOk = (input: unknown) => typeof input === "string" && authConfigured() && same(input, process.env.APP_PASSWORD!);
// The password is part of the signature, so changing it signs every device out.
const cookieSignature = (expires: string) => sign(`session:${expires}:${process.env.APP_PASSWORD}`);
export function makeCookie(clear = false): string {
  const age = clear ? 0 : SESSION_DAYS * 86400;
  const expires = String(Date.now() + age * 1000);
  const value = clear ? "" : `${expires}.${cookieSignature(expires)}`;
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${process.env.VERCEL ? "; Secure" : ""}`;
}
export function cookieOk(header: string | null): boolean {
  if (!authConfigured()) return false;
  const value = header?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
  const [expires, mac] = value.split(".");
  return !!mac && Number(expires) > Date.now() && same(mac, cookieSignature(expires));
}

export const cronToken = () => sign("cron").slice(0, 32);
export const cronTokenOk = (input: string | null) => !!input && authConfigured() && same(input, cronToken());

let cached: { secret: string; key: Buffer } | undefined;
function key(): Buffer {
  if (cached?.secret !== secret()) cached = { secret: secret(), key: scryptSync(secret(), "switchyard-session", 32) };
  return cached!.key;
}
export function seal(value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function unseal<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    const b = Buffer.from(text, "base64");
    const d = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
  } catch { return null; }
}
