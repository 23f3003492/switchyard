export const KINDS = ["TEXT", "PHOTO", "VIDEO", "DOCUMENT", "AUDIO", "VOICE"] as const;
export type Kind = (typeof KINDS)[number];
/** The single-choice filter used in ForwardX's published sample files. */
const FROM_FILTER: Record<string, Kind[]> = {
  TEXT_ONLY: ["TEXT"], MEDIA_ONLY: ["PHOTO", "VIDEO", "DOCUMENT", "AUDIO", "VOICE"], PHOTOS: ["PHOTO"], VIDEOS: ["VIDEO"], DOCUMENTS: ["DOCUMENT"], AUDIO: ["AUDIO"], VOICE: ["VOICE"],
};
export const CATEGORIES = ["MOVIE", "TV_SHOW", "COMBINED", "SPLIT"] as const;
export type Category = (typeof CATEGORIES)[number];
export const SENDER_FILTERS = ["ANY", "SPECIFIC", "ADMINS", "ANONYMOUS_ADMINS", "VERIFIED"] as const;
export type SenderFilter = (typeof SENDER_FILTERS)[number];

export type ChatKind = "user" | "group" | "channel";
/** `id` is the marked id Telegram clients show (-100… for channels). `hash` lets us address the chat again. */
export interface Chat { id: string; title: string; kind: ChatKind; hash?: string; canPost?: boolean; broadcast?: boolean }

export interface Replacement { find: string; replace: string; regex: boolean; caseSensitive: boolean }

export interface Rule {
  id: string; name: string; enabled: boolean;
  source: Chat | null; targets: Chat[];
  priority: number; exclusiveStop: boolean; copyMode: boolean;
  kinds: Kind[]; categories: Category[]; categoryMatchAll: boolean;
  senderFilter: SenderFilter; senderIds: string;
  keywordInclude: string; keywordExclude: string; keywordRegex: boolean; keywordCaseSensitive: boolean; keywordWholeWord: boolean;
  minFileSizeBytes: number; maxFileSizeBytes: number; fileNameContains: string; fileNameEndsWith: string; fileNameRegex: string;
  cleanFilenameCaption: boolean; removeLinks: boolean; removeUsernames: boolean; removeHashtags: boolean; removeEmojis: boolean;
  headerText: string; footerText: string; replacements: Replacement[];
  scheduleEnabled: boolean; scheduleStartMinute: number; scheduleEndMinute: number; /** bit 0 = Monday */ scheduleDaysMask: number;
  delaySeconds: number; maxRetries: number; syncEdits: boolean; syncDeletes: boolean;
}

export interface Settings {
  catchUp: boolean;
  dedupe: "RULE" | "DESTINATION" | "OFF";
  minIntervalMs: number;
  globalDelaySeconds: number;
  timeZone: string;
}
export const DEFAULT_SETTINGS: Settings = { catchUp: false, dedupe: "RULE", minIntervalMs: 1200, globalDelaySeconds: 0, timeZone: "UTC" };

export type MsgKind = "TEXT" | "PHOTO" | "VIDEO" | "DOCUMENT" | "AUDIO" | "VOICE" | "OTHER";
export interface Msg {
  id: number; date: number; editDate: number; text: string; groupId?: string; kind: MsgKind;
  fileName: string; fileSize: number; mediaId?: string;
  senderId: string; anonymous: boolean; verified: boolean; admin?: boolean;
  noForwards: boolean; service: boolean; raw?: unknown;
}

export interface LogEntry { t: number; status: "sent" | "skipped" | "failed" | "info"; rule: string; route: string; text: string; reason?: string; /** Opens the original in Telegram. */ link?: string }

export type JobRange = "ALL" | "LAST_N" | "NEW" | "RANGE";
export interface Job {
  id: string; source: Chat; dryRun: boolean; range: JobRange; count: number; from: number; to: number;
  order: "OLDEST" | "NEWEST"; /** Further sources to catch up on after this one. */ queue?: { source: Chat; from: number; to: number }[]; prepared: boolean;
  /** Inclusive message id bounds and the last id handled. */
  lo: number; hi: number; cursor: number;
  seen: number; sent: number; skipped: number; failed: number;
  done: boolean; error?: string; createdAt: number;
}
export type JobControl = "run" | "pause";

export interface Counter { sent: number; failed: number; skipped: number; last?: number; error?: string }
export interface State {
  cursors: Record<string, number>;
  backfilled: Record<string, number>;
  /** Posts that arrived while forwarding was off: after `from`, up to `to`. */
  missed: Record<string, { from: number; to?: number }>;
  recent: Record<string, { id: number; edit: number }[]>;
  rules: Record<string, Counter>;
  days: Record<string, Counter>;
  pausedUntil: number;
  lastRun: number;
  lastError: string;
}
export const emptyState = (): State => ({ cursors: {}, backfilled: {}, missed: {}, recent: {}, rules: {}, days: {}, pausedUntil: 0, lastRun: 0, lastError: "" });

export function newRule(): Rule {
  return {
    id: "", name: "", enabled: true, source: null, targets: [], priority: 0, exclusiveStop: false, copyMode: false,
    kinds: [], categories: [], categoryMatchAll: false, senderFilter: "ANY", senderIds: "",
    keywordInclude: "", keywordExclude: "", keywordRegex: false, keywordCaseSensitive: false, keywordWholeWord: false,
    minFileSizeBytes: 0, maxFileSizeBytes: 0, fileNameContains: "", fileNameEndsWith: "", fileNameRegex: "",
    cleanFilenameCaption: false, removeLinks: false, removeUsernames: false, removeHashtags: false, removeEmojis: false,
    headerText: "", footerText: "", replacements: [],
    scheduleEnabled: false, scheduleStartMinute: 1320, scheduleEndMinute: 360, scheduleDaysMask: 127,
    delaySeconds: 0, maxRetries: 3, syncEdits: false, syncDeletes: false,
  };
}

const LIMITS: Partial<Record<keyof Rule, [number, number]>> = {
  priority: [0, 100], delaySeconds: [0, 120], maxRetries: [0, 10], scheduleStartMinute: [0, 1439], scheduleEndMinute: [0, 1439],
  scheduleDaysMask: [0, 127], minFileSizeBytes: [0, 1e13], maxFileSizeBytes: [0, 1e13],
};

function cleanChat(value: any): Chat | null {
  const id = String(value?.id ?? "");
  if (!/^-?[1-9]\d*$/.test(id)) return null;
  const kind: ChatKind = ["user", "group", "channel"].includes(value.kind) ? value.kind
    : id.startsWith("-100") ? "channel" : id.startsWith("-") ? "group" : "user";
  return { id, title: String(value.title || id).slice(0, 200), kind, ...(value.hash ? { hash: String(value.hash) } : {}) };
}

/** Turns anything (form data, imported JSON) into a well-formed rule. Unknown fields are dropped. */
export function normalizeRule(input: any): Rule {
  const rule = newRule() as any;
  for (const key of Object.keys(rule)) {
    const value = input?.[key];
    if (value === undefined || value === null || ["source", "targets", "replacements", "categories", "kinds"].includes(key)) continue;
    if (typeof rule[key] === "number") {
      const [lo, hi] = LIMITS[key as keyof Rule]!;
      if (Number.isFinite(Number(value))) rule[key] = Math.min(hi, Math.max(lo, Math.round(Number(value))));
    } else if (typeof rule[key] === "boolean") rule[key] = value === true;
    else rule[key] = String(value).slice(0, 4000);
  }
  rule.kinds = Array.isArray(input?.kinds) ? KINDS.filter((k) => input.kinds.includes(k)) : FROM_FILTER[input?.mediaFilter] ?? [];
  if (!SENDER_FILTERS.includes(rule.senderFilter)) rule.senderFilter = "ANY";
  if (Array.isArray(input?.categories)) rule.categories = CATEGORIES.filter((c) => input.categories.includes(c));
  if (Array.isArray(input?.replacements)) {
    rule.replacements = input.replacements.filter((r: any) => r?.find).slice(0, 50).map((r: any) => ({
      find: String(r.find), replace: String(r.replace ?? ""), regex: r.regex === true, caseSensitive: r.caseSensitive === true,
    }));
  }
  // ForwardX's sample files use sourceChatId and sourceTitle.
  rule.source = cleanChat(input?.source ?? { id: input?.sourceChatId, title: input?.sourceTitle });
  const targets = Array.isArray(input?.targets) ? input.targets : [];
  const seen = new Set<string>();
  rule.targets = targets.map((t: any) => cleanChat({ ...t, id: t?.id ?? t?.chatId })).filter((c: Chat | null) => c && !seen.has(c.id) && seen.add(c.id));
  return rule;
}

export function ruleProblem(rule: Rule): string | null {
  if (!rule.name.trim()) return "Give the rule a name.";
  if (!rule.source) return "Choose a chat to forward from.";
  if (!rule.targets.length) return "Choose at least one chat to forward to.";
  if (rule.targets.some((t) => t.id === rule.source!.id)) return "The source can't also be a destination.";
  if (rule.maxFileSizeBytes && rule.minFileSizeBytes > rule.maxFileSizeBytes) return "The smallest file size is larger than the biggest.";
  if (rule.scheduleEnabled && !rule.scheduleDaysMask) return "Pick at least one day for the schedule.";
  const patterns: [string, string][] = [["File name pattern", rule.fileNameRegex]];
  if (rule.keywordRegex) patterns.push(["Contains pattern", rule.keywordInclude], ["Skip pattern", rule.keywordExclude]);
  for (const r of rule.replacements) if (r.regex) patterns.push(["Find pattern", r.find]);
  for (const [label, source] of patterns) {
    try { new RegExp(source, "u"); } catch { try { new RegExp(source); } catch { return `${label} isn't a valid regular expression.`; } }
  }
  return null;
}

