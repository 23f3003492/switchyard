import test from "node:test";
import assert from "node:assert/strict";
import { classify, editCaption, inSchedule, rejection, route } from "../lib/engine.ts";
import { newRule, normalizeRule, ruleProblem, type Msg, type Rule } from "../lib/types.ts";

const rule = (r: Partial<Rule> = {}): Rule => ({ ...newRule(), id: "r", name: "r", ...r });
const msg = (m: Partial<Msg> = {}): Msg => ({ id: 1, date: 1766404800, editDate: 0, text: "", kind: "VIDEO", fileName: "", fileSize: 0, senderId: "5", anonymous: false, verified: false, noForwards: false, service: false, ...m });

test("categories", () => {
  const cases: [string, string][] = [
    ["Harbour (2021) 1080p WEB-DL.mkv", "MOVIE"], ["Ferry.2010.BluRay.x264.mkv", "MOVIE"], ["Ferry 2014 2160p HDR.mkv", "MOVIE"],
    ["Tide S01E05 1080p.mkv", "TV_SHOW"], ["The Bureau 1x05.mkv", "TV_SHOW"], ["Tide Season 2 Episode 3.mkv", "TV_SHOW"],
    ["Tide.S01.E01-E06.mkv", "TV_SHOW,COMBINED"], ["Tide Complete Season 1.mkv", "TV_SHOW,COMBINED"], ["Tide S04 Batch.zip", "TV_SHOW,COMBINED"],
    ["EP01 to EP12 720p", "TV_SHOW,COMBINED"], ["Tide S01E01-E06.mkv", "TV_SHOW,COMBINED"],
    ["Big.2021.1080p.mkv.001", "MOVIE,SPLIT"], ["film.part1.rar", "MOVIE,SPLIT"], ["Film.cd2.avi", "MOVIE,SPLIT"],
    ["Tide S01 E01-E06.mkv.001", "TV_SHOW,COMBINED,SPLIT"], ["The Complete Fool 2024.mkv", "MOVIE"], ["Harbour Part Two 2024 1920x1080.mkv", "MOVIE"],
    ["Tide S01E05 - 1080p.mkv", "TV_SHOW"],
  ];
  for (const [name, want] of cases) assert.equal(classify({ text: "", fileName: name, kind: "DOCUMENT" }).join(), want, name);
  assert.deepEqual(classify({ text: "hello 2024", fileName: "", kind: "TEXT" }), []);
  assert.deepEqual(classify({ text: "", fileName: "invoice.pdf", kind: "DOCUMENT" }), []);
});

test("filters", () => {
  const r = (x: Partial<Rule>, m: Partial<Msg>) => rejection(rule(x), msg(m), "UTC");
  assert.equal(r({}, {}), null);
  assert.equal(r({ kinds: ["VIDEO", "PHOTO"] }, {}), null);
  assert.match(r({ kinds: ["PHOTO"] }, {})!, /type/);
  assert.ok(r({ kinds: ["PHOTO"] }, { kind: "OTHER" })); assert.equal(r({}, { kind: "OTHER" }), null);
  assert.equal(r({ keywordInclude: "1080p, 4k" }, { text: "Film 4K" }), null);
  assert.ok(r({ keywordInclude: "1080p, 4k", keywordCaseSensitive: true }, { text: "Film 4K" }));
  assert.ok(r({ keywordExclude: "ad" }, { text: "Shadow" }));
  assert.equal(r({ keywordExclude: "ad", keywordWholeWord: true }, { text: "Shadow" }), null);
  assert.equal(r({ keywordInclude: "S\\d{2}E\\d{2}", keywordRegex: true }, { text: "x S01E02" }), null);
  assert.ok(r({ minFileSizeBytes: 100 }, { fileSize: 99 })); assert.ok(r({ maxFileSizeBytes: 100 }, { fileSize: 101 }));
  assert.equal(r({ fileNameEndsWith: ".mkv, .mp4", fileNameContains: "x265" }, { fileName: "A.X265.MKV" }), null);
  assert.ok(r({ fileNameRegex: "E\\d{2}\\.mkv$" }, { fileName: "a.mkv" }));
  assert.equal(r({ senderFilter: "SPECIFIC", senderIds: "4, 5" }, {}), null);
  assert.ok(r({ senderFilter: "ADMINS" }, {})); assert.equal(r({ senderFilter: "ADMINS" }, { admin: true }), null);
  assert.ok(r({}, { noForwards: true }));
  assert.ok(r({ categories: ["MOVIE", "SPLIT"], categoryMatchAll: true }, { fileName: "A 2021.mkv" }));
  assert.equal(r({ categories: ["MOVIE", "SPLIT"] }, { fileName: "A 2021.mkv" }), null);
});

test("schedule crosses midnight and respects time zones", () => {
  // Mon–Fri 22:00–06:00. 2026-12-25 is a Friday, and its night runs into Saturday morning.
  const r = rule({ scheduleEnabled: true, scheduleDaysMask: 0b11111 });
  for (const [when, zone, want] of [["2026-12-25T23:00Z", "UTC", true], ["2026-12-26T05:00Z", "UTC", true], ["2026-12-26T23:00Z", "UTC", false], ["2026-12-28T05:00Z", "UTC", false],
    ["2026-12-25T12:00Z", "UTC", false], ["2026-12-25T17:00Z", "Asia/Kolkata", true]] as const) assert.equal(inSchedule(r, Date.parse(when) / 1000, zone), want, when);
});

test("priority, and rules that stop the others, work on whole albums", () => {
  const rules = [rule({ id: "low" }), rule({ id: "high", priority: 9, exclusiveStop: true, kinds: ["PHOTO"] })];
  const hit = (g: Msg[]) => route(rules, g, "UTC").filter((x) => x.passing.size).map((x) => x.rule.id);
  assert.deepEqual(hit([msg()]), ["low"]);
  assert.deepEqual(hit([msg(), msg({ id: 2, kind: "PHOTO" })]), ["high"]);
});

test("caption edits", () => {
  const messy = "🎬 Harbour Lights (2021) 1080p WEB-DL.mkv\n━━━━━━━\n📥 via @SomeBot   🔗 https://t.me/somewhere\n#Bolly #Movies";
  const e = (r: Partial<Rule>, t: string, f = "") => editCaption(rule({ copyMode: true, ...r }), t, f);
  assert.equal(e({ cleanFilenameCaption: true }, messy), "Harbour Lights (2021) 1080p WEB-DL.mkv");
  assert.equal(e({ cleanFilenameCaption: true }, "x.mkv.001 join us"), "x.mkv.001");
  assert.equal(e({ cleanFilenameCaption: true }, "@a_bot", "file.mkv"), "file.mkv");
  assert.equal(e({ cleanFilenameCaption: true }, "🎬 फ़िल्म 2021.mkv"), "फ़िल्म 2021.mkv");
  assert.equal(e({ removeLinks: true, removeUsernames: true, removeHashtags: true, removeEmojis: true }, "Hi 👋🏽 @bob see https://x.y/z #tag ok me@mail.com"), "Hi see ok me@mail.com");
  assert.equal(e({ removeEmojis: true }, "映画 🎬 한국어"), "映画 한국어");
  assert.equal(e({ headerText: "Top", footerText: "End" }, "mid"), "Top\nmid\nEnd");
  assert.equal(e({ replacements: [{ find: "a.b", replace: "$1", regex: false, caseSensitive: false }] }, "A.B axb"), "$1 axb");
  assert.equal(e({ replacements: [{ find: "(\\d+)p", replace: "$1", regex: true, caseSensitive: false }] }, "720p"), "720");
  assert.equal(editCaption(rule({ copyMode: false, headerText: "Top" }), "mid", ""), "mid");
});

test("rules survive export and import, sample files load, bad rules are refused", () => {
  const full = rule({ source: { id: "-1001", title: "S", kind: "channel" }, targets: [{ id: "-1002", title: "T", kind: "channel" }], kinds: ["VIDEO"], fileNameContains: "x", replacements: [{ find: "a", replace: "b", regex: true, caseSensitive: true }], scheduleDaysMask: 5 });
  assert.deepEqual(normalizeRule(JSON.parse(JSON.stringify(full))), full);
  const r = normalizeRule({ name: "A", sourceChatId: -1001, sourceTitle: "S", targets: [{ chatId: -1002, title: "T" }], priority: 500, mediaFilter: "VIDEOS", junk: 1 });
  assert.equal(r.source!.id, "-1001"); assert.equal(r.targets[0].id, "-1002"); assert.equal(r.priority, 100); assert.deepEqual(r.kinds, ["VIDEO"]);
  assert.ok(!("junk" in r)); assert.equal(ruleProblem(r), null);
  assert.ok(ruleProblem(normalizeRule({ name: "A", sourceChatId: 0, targets: [] })));
  assert.ok(ruleProblem({ ...r, targets: [r.source!] })); assert.ok(ruleProblem({ ...r, fileNameRegex: "(" }));
});
