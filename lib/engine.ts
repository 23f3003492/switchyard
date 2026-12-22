// Pure rule logic: no I/O, so the browser's "Try it" panel and the server give identical answers.
import type { Category, Msg, Rule } from "./types.ts";

// ---- What kind of release is this? ----
const VIDEO = "mkv|mp4|avi|mov|m4v|webm|wmv|flv|mpg|mpeg|ts|m2ts";
const ARCHIVE = "zip|rar|7z|tar|gz|iso";
const FILE_EXT = `${VIDEO}|${ARCHIVE}|srt|ass|mp3|flac|m4a|aac|ogg|opus|wav|pdf|epub|cbz|cbr|mobi|apk|exe|doc|docx`;

const MEDIA_FILE = new RegExp(`\\.(?:${VIDEO}|${ARCHIVE})(?:\\.\\d{3})?(?![a-z0-9])`, "i");
const SPLIT = [
  new RegExp(`\\.(?:${FILE_EXT})\\.\\d{3}(?!\\d)`, "i"),
  new RegExp(`[\\s._-](?:part|cd|disc)\\d{1,3}\\.(?:${VIDEO}|${ARCHIVE})(?![a-z0-9])`, "i"),
  /\.(?:z|r)\d{2}(?!\d)/i,
];
const EPISODE = /\bS\d{1,2}[\s-]*E(?:P)?\d{1,4}|\b\d{1,2}x\d{2,3}\b|\bseason\s*\d{1,2}\b.{0,20}\bep(?:isode)?\s*\d{1,4}/i;
const SEASON_MARK = /\bS\d{1,2}\b|\bseason\s*\d{1,2}\b/i;
const EPISODE_SPAN = /\bE(?:P(?:ISODE)?S?)?\s*\d{1,4}\s*(?:-|–|—|~|to)\s*(?:E(?:P(?:ISODE)?)?\s*)?\d{1,4}\b|\bS\d{1,2}\s*(?:-|–|to)\s*S\d{1,2}\b/i;
const EPISODE_SPAN_IN_SEASON = /\bS\d{1,2}\s*E(?:P)?\d{1,4}\s*(?:-|–|~|to)\s*E(?:P)?\d{1,4}\b/i;
const BUNDLE = /\b(?:complete|batch|pack|all episodes)\b/i;
const RELEASE_YEAR = /(?:^|[\s([])(?:19|20)\d{2}(?=$|[\s)\]])/;

/** Looks at the caption and the file name together. One file can be several things at once. */
export function classify(msg: Pick<Msg, "text" | "fileName" | "kind">): Category[] {
  const raw = `${msg.text}\n${msg.fileName}`;
  const text = raw.replace(/[._]/g, " ");
  const split = SPLIT.some((re) => re.test(raw));
  const pack = EPISODE_SPAN.test(text) || EPISODE_SPAN_IN_SEASON.test(text) || (BUNDLE.test(text) && SEASON_MARK.test(text)) || /\bbatch\b/i.test(text);
  const show = pack || EPISODE.test(text) || SEASON_MARK.test(text);
  const file = msg.kind === "VIDEO" || msg.kind === "DOCUMENT";
  const film = file && !show && (msg.kind === "VIDEO" || RELEASE_YEAR.test(text) || MEDIA_FILE.test(raw));
  const out: Category[] = [];
  if (film) out.push("MOVIE");
  if (show) out.push("TV_SHOW");
  if (pack) out.push("COMBINED");
  if (split) out.push("SPLIT");
  return out;
}

// ---- Filters ----
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function regex(source: string, flags: string): RegExp | null {
  try { return new RegExp(source, flags + "u"); } catch { try { return new RegExp(source, flags); } catch { return null; } }
}

function findKeyword(text: string, spec: string, rule: Rule): string | null {
  const flags = rule.keywordCaseSensitive ? "" : "i";
  if (rule.keywordRegex) return regex(spec, flags)?.exec(text)?.[0] ?? null;
  for (const word of list(spec)) {
    const body = rule.keywordWholeWord ? `(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])` : escape(word);
    if (new RegExp(body, flags + "u").test(text)) return word;
  }
  return null;
}

const zoned = new Map<string, Intl.DateTimeFormat>();
/** Weekday (0 = Monday) and minute of day for a unix time in a time zone. */
export function localTime(unix: number, timeZone: string): { day: number; minute: number; date: string } {
  let f = zoned.get(timeZone);
  if (!f) {
    const opts = { weekday: "short", hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23" } as const;
    try { f = new Intl.DateTimeFormat("en-US", { ...opts, timeZone }); } catch { f = new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }); }
    zoned.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(unix * 1000).map((x) => [x.type, x.value]));
  return {
    day: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday),
    minute: Number(p.hour) * 60 + Number(p.minute),
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

/** An overnight window belongs to the day it starts on. Equal start and end means all day. */
export function inSchedule(rule: Rule, unix: number, timeZone: string): boolean {
  if (!rule.scheduleEnabled) return true;
  const { day, minute } = localTime(unix, timeZone);
  const { scheduleStartMinute: start, scheduleEndMinute: end, scheduleDaysMask: mask } = rule;
  const on = (d: number) => (mask & (1 << ((d + 7) % 7))) !== 0;
  if (start === end) return on(day);
  if (start < end) return on(day) && minute >= start && minute < end;
  return (minute >= start && on(day)) || (minute < end && on(day - 1));
}

export const CATEGORY_NAME: Record<Category, string> = { MOVIE: "Movie", TV_SHOW: "TV show", COMBINED: "Episode pack", SPLIT: "Split file" };

/** Returns null when the message passes, otherwise the reason it doesn't. */
export function rejection(rule: Rule, msg: Msg, timeZone: string): string | null {
  if (msg.service) return "Service message";
  if (msg.noForwards) return "Chat blocks saving and forwarding";
  if (rule.kinds.length && (msg.kind === "OTHER" || !rule.kinds.includes(msg.kind))) return `Wrong type (${msg.kind.toLowerCase()})`;

  if (rule.categories.length) {
    const found = classify(msg);
    const ok = rule.categoryMatchAll ? rule.categories.every((c) => found.includes(c)) : rule.categories.some((c) => found.includes(c));
    if (!ok) return `Not the right release (${found.map((c) => CATEGORY_NAME[c].toLowerCase()).join(", ") || "nothing detected"})`;
  }

  if (rule.senderFilter === "SPECIFIC" && !list(rule.senderIds).includes(msg.senderId)) return "Sender not on the list";
  if (rule.senderFilter === "ADMINS" && !msg.admin && !msg.anonymous) return "Sender isn't an admin";
  if (rule.senderFilter === "ANONYMOUS_ADMINS" && !msg.anonymous) return "Not posted as the chat";
  if (rule.senderFilter === "VERIFIED" && !msg.verified) return "Sender isn't verified";

  if (rule.keywordInclude.trim() && findKeyword(msg.text, rule.keywordInclude, rule) === null) return "No required keyword";
  if (rule.keywordExclude.trim()) {
    const hit = findKeyword(msg.text, rule.keywordExclude, rule);
    if (hit !== null) return `Contains "${hit}"`;
  }

  const name = msg.fileName.toLowerCase();
  if (rule.minFileSizeBytes && msg.fileSize < rule.minFileSizeBytes) return "File too small";
  if (rule.maxFileSizeBytes && msg.fileSize > rule.maxFileSizeBytes) return "File too big";
  if (list(rule.fileNameContains).length && !list(rule.fileNameContains).some((w) => name.includes(w.toLowerCase()))) return "File name doesn't match";
  if (list(rule.fileNameEndsWith).length && !list(rule.fileNameEndsWith).some((w) => name.endsWith(w.toLowerCase()))) return "File ending doesn't match";
  if (rule.fileNameRegex && !regex(rule.fileNameRegex, "i")?.test(msg.fileName)) return "File name doesn't match the pattern";

  if (!inSchedule(rule, msg.date, timeZone)) return "Outside the schedule";
  return null;
}

/**
 * Runs one message, or one album, past the rules, highest priority first. A rule that stops the others and takes
 * any part of the album keeps all of it, so albums are never torn between destinations.
 */
export function route(rules: Rule[], group: Msg[], timeZone: string) {
  const out: { rule: Rule; passing: Set<number>; reason: string | null }[] = [];
  for (const rule of [...rules].sort((a, b) => b.priority - a.priority)) {
    const results = group.map((m) => ({ id: m.id, reason: rejection(rule, m, timeZone) }));
    const passing = new Set(results.filter((r) => r.reason === null).map((r) => r.id));
    out.push({ rule, passing, reason: results.find((r) => r.reason)?.reason ?? null });
    if (passing.size && rule.exclusiveStop) break;
  }
  return out;
}

// ---- Caption edits ----
const LINK = /\[?\b(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/)\S+/giu;
const USERNAME = /(?<![\p{L}\p{N}_.])@[A-Za-z]\w{2,}/gu;
const HASHTAG = /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;
const EMOJI = /(?![©®™])\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3]/gu;
const DECORATION = /[\u2500-\u25FF\u2600-\u27BF\u2900-\u297F\u2B00-\u2BFF•|~*=]+/gu;
const NAME_END = new RegExp(`^.*?\\.(?:${FILE_EXT})(?:\\.\\d{3})?(?![a-z0-9])`, "i");

const tidy = (s: string) => s.split("\n").map((l) => l.replace(/[ \t]{2,}/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();

/** The first line that names a file, without decoration. Falls back to the real file name. */
function nameOnly(text: string, fileName: string): string {
  const lines = tidy(text.replace(LINK, "").replace(USERNAME, "").replace(HASHTAG, "").replace(EMOJI, "").replace(DECORATION, " ")).split("\n").filter(Boolean);
  for (const line of lines) {
    const m = NAME_END.exec(line);
    if (m) return m[0].trim();
  }
  return fileName || lines[0] || "";
}

export function hasEdits(rule: Rule): boolean {
  return rule.copyMode && (rule.cleanFilenameCaption || rule.removeLinks || rule.removeUsernames || rule.removeHashtags || rule.removeEmojis
    || !!rule.headerText.trim() || !!rule.footerText.trim() || rule.replacements.length > 0);
}

/** `rest` marks the later items of an album: they are cleaned, but get no header, footer or file name. */
export function editCaption(rule: Rule, text: string, fileName: string, rest = false): string {
  if (!hasEdits(rule)) return text;
  let out = text;
  if (rule.cleanFilenameCaption) out = nameOnly(out, rest ? "" : fileName);
  if (rule.removeLinks) out = out.replace(LINK, "");
  if (rule.removeUsernames) out = out.replace(USERNAME, "");
  if (rule.removeHashtags) out = out.replace(HASHTAG, "");
  if (rule.removeEmojis) out = out.replace(EMOJI, "");
  for (const r of rule.replacements) {
    const flags = r.caseSensitive ? "g" : "gi";
    const re = r.regex ? regex(r.find, flags) : new RegExp(escape(r.find), flags);
    if (re) out = r.regex ? out.replace(re, r.replace) : out.replace(re, () => r.replace);
  }
  out = tidy(out);
  return rest ? out : [rule.headerText.trim(), out, rule.footerText.trim()].filter(Boolean).join("\n");
}
