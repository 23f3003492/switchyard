"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CATEGORY_NAME, classify, editCaption, hasEdits, rejection } from "@/lib/engine";
import { CATEGORIES, newRule, ruleProblem, type Job, type Kind, type Msg, type MsgKind, type Rule, type SenderFilter } from "@/lib/types";
import { api, BackIcon, ChatPicker, Chips, Field, Toggle, useAction, useApp } from "./ui";

const KIND_CHOICES: [Kind, string][] = [["TEXT", "Text"], ["PHOTO", "Photos"], ["VIDEO", "Videos"], ["DOCUMENT", "Files"], ["AUDIO", "Audio"], ["VOICE", "Voice"]];
const SENDERS: [SenderFilter, string][] = [["ANY", "Anyone"], ["ADMINS", "Admins"], ["ANONYMOUS_ADMINS", "Posted as the chat"], ["VERIFIED", "Verified accounts"], ["SPECIFIC", "Chosen people"]];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MB = 1048576;

const PRESETS: [string, Partial<Rule>][] = [
  ["Copy everything", { name: "Copy everything" }],
  ["Movies, tidy captions", { name: "Movies", copyMode: true, categories: ["MOVIE"], cleanFilenameCaption: true }],
  ["Series only", { name: "Series", categories: ["TV_SHOW"] }],
  ["Big videos, no samples", { name: "Big videos", kinds: ["VIDEO"], minFileSizeBytes: 100 * MB, keywordExclude: "sample, trailer", keywordWholeWord: true }],
];

export function RulesPage() {
  const { state, refresh, toast } = useApp();
  const rules = [...state.rules].sort((a, b) => b.priority - a.priority);
  const toggle = async (r: Rule) => {
    try { await api("rules/toggle", { id: r.id, enabled: !r.enabled }); } catch (e) { toast((e as Error).message); }
    await refresh();
  };
  return (
    <div className="page">
      <div className="bar"><h1>Rules</h1>{rules.length > 0 && <a className="btn quiet" href="#/history">Import history</a>}<a className="btn" href="#/rules/new">New rule</a></div>
      <div className="list">
        {rules.map((r) => {
          const problem = ruleProblem(r), n = state.stats.rules[r.id];
          return (
            <div className="row" key={r.id}>
              <a className="grow" href={`#/rules/${r.id}`} style={{ textDecoration: "none" }}>
                <div className="clip" style={{ fontWeight: 600 }}>{r.name}</div>
                <div className={`small ${problem ? "bad" : "muted"}`}>{problem ?? `${r.source!.title} → ${r.targets.map((t) => t.title).join(", ")}`}</div>
                <div className="muted small num">{n?.sent ?? 0} forwarded{n?.failed ? `, ${n.failed} failed` : ""}{r.priority ? ` · priority ${r.priority}` : ""}</div>
              </a>
              <button type="button" role="switch" aria-checked={r.enabled} aria-label={`${r.name} active`} className="pillbtn" onClick={() => toggle(r)}><span className="pill" /></button>
            </div>
          );
        })}
        {!rules.length && <div className="empty"><h2>No rules yet</h2><p className="muted">A rule says which chat to watch, what to look for and where to send it.</p><a className="btn" href="#/rules/new">Add a rule</a></div>}
      </div>
    </div>
  );
}

const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const fromTime = (s: string) => { const [h, m] = s.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const flip = <T,>(all: T[], x: T) => (all.includes(x) ? all.filter((y) => y !== x) : [...all, x]);
const join = (...parts: (string | false | 0)[]) => parts.filter(Boolean).join(", ");

function Section({ title, summary, children }: { title: string; summary: string; children: ReactNode }) {
  return <details className="panel"><summary><span className="grow"><h2>{title}</h2><span className="muted small clip">{summary}</span></span></summary><div className="stack">{children}</div></details>;
}

export function RuleEditor({ id }: { id: string }) {
  const { state, refresh, toast } = useApp();
  const original = useMemo(() => (id === "new" ? newRule() : state.rules.find((r) => r.id === id)), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [rule, setRule] = useState<Rule | undefined>(original);
  const [picking, setPicking] = useState<"source" | "target" | null>(null);
  const [error, setError] = useState("");
  const [busy, run] = useAction();
  const dirty = useRef(false);
  dirty.current = JSON.stringify(rule) !== JSON.stringify(original);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); };
    addEventListener("beforeunload", warn); return () => removeEventListener("beforeunload", warn);
  }, []);

  if (!rule) return <div className="page"><h1>This rule no longer exists</h1><a className="btn" href="#/rules">Back to rules</a></div>;
  const set = (patch: Partial<Rule> | ((r: Rule) => Partial<Rule>)) => { setRule((r) => ({ ...r!, ...(typeof patch === "function" ? patch(r!) : patch) })); setError(""); };
  const text = (key: keyof Rule, placeholder = "") => ({ value: rule[key] as string, placeholder, autoCapitalize: "off", onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }) });
  const number = (key: keyof Rule, max: number, scale = 1) => ({
    type: "number", inputMode: "numeric" as const, min: 0, max, value: rule[key] ? String((rule[key] as number) / scale) : "", placeholder: "0",
    onChange: (e: { target: { value: string } }) => set({ [key]: Math.min(max, Math.max(0, Number(e.target.value) || 0)) * scale }),
  });
  const back = () => { if (!dirty.current || confirm("Leave without saving this rule?")) location.hash = "#/rules"; };
  const leave = async (path: string, body: unknown, done: string) => { await api(path, body); await refresh(); location.hash = "#/rules"; toast(done); };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const problem = ruleProblem(rule);
    if (problem) return setError(problem);
    run(async () => {
      await leave("rules/save", rule, "Rule saved");
      if (state.power) api("tick", {}).catch(() => {}); // marks the starting point in a new source straight away
    });
  };
  const size = rule.minFileSizeBytes || rule.maxFileSizeBytes ? `${rule.minFileSizeBytes / MB}–${rule.maxFileSizeBytes ? rule.maxFileSizeBytes / MB : "∞"} MB` : "";

  return (
    <form className="page" onSubmit={save}>
      <div className="bar"><button type="button" className="icon" aria-label="Back to rules" onClick={back}><BackIcon /></button><h1>{id === "new" ? "New rule" : "Edit rule"}</h1></div>

      {id === "new" && <div className="stack"><span className="label">Start from</span><div className="chips">{PRESETS.map(([name, patch]) => <button type="button" className="chip" key={name} onClick={() => setRule((r) => ({ ...newRule(), source: r!.source, targets: r!.targets, ...patch }))}>{name}</button>)}</div></div>}

      <div className="panel">
        <Field label="Name"><input {...text("name", "Movies backup")} autoCapitalize="sentences" maxLength={80} /></Field>
        <div className="field"><span>From</span>
          <button type="button" className="chip" style={{ width: "100%", justifyContent: "space-between" }} onClick={() => setPicking("source")}><span className="clip">{rule.source?.title ?? "Choose a chat"}</span><span className="muted small">{rule.source ? "Change" : ""}</span></button>
        </div>
        <div className="field"><span>To</span>
          <div className="chips">
            {rule.targets.map((t) => <button type="button" key={t.id} className="chip" aria-label={`Remove ${t.title}`} onClick={() => set((r) => ({ targets: r.targets.filter((x) => x.id !== t.id) }))}><span className="clip">{t.title}</span><span aria-hidden>×</span></button>)}
            <button type="button" className="chip" onClick={() => setPicking("target")}>{rule.targets.length ? "Add another" : "Choose chats"}</button>
          </div>
        </div>
        <div className="field"><span>What to forward</span><Chips<Kind | "ALL"> label="What to forward" options={[["ALL", "Everything"], ...KIND_CHOICES]} value={rule.kinds.length ? rule.kinds : ["ALL"]} onChange={(k) => set((r) => ({ kinds: k === "ALL" ? [] : flip(r.kinds, k) }))} /></div>
        <Toggle label="Send as a copy" hint={'Leaves out the "Forwarded from" line. Needed for caption edits.'} value={rule.copyMode} onChange={(copyMode) => set({ copyMode })} />
      </div>

      <Section title="Words" summary={join(rule.keywordInclude && `has ${rule.keywordInclude}`, rule.keywordExclude && `not ${rule.keywordExclude}`) || "Any text"}>
        <Field label="Only if it contains" hint={rule.keywordRegex ? "One regular expression" : "Separate with commas. Any one is enough."}><input {...text("keywordInclude", rule.keywordRegex ? "S\\d{2}E\\d{2}" : "1080p, 4k")} /></Field>
        <Field label="Skip if it contains"><input {...text("keywordExclude", "sample, trailer")} /></Field>
        <Toggle label="Match whole words only" value={rule.keywordWholeWord} onChange={(keywordWholeWord) => set({ keywordWholeWord })} />
        <Toggle label="Match upper and lower case exactly" value={rule.keywordCaseSensitive} onChange={(keywordCaseSensitive) => set({ keywordCaseSensitive })} />
        <Toggle label="Use regular expressions" value={rule.keywordRegex} onChange={(keywordRegex) => set({ keywordRegex })} />
      </Section>

      <Section title="Files" summary={join(rule.categories.length > 0 && rule.categories.map((c) => CATEGORY_NAME[c]).join(rule.categoryMatchAll ? " + " : " or "), size, rule.fileNameContains, rule.fileNameEndsWith, rule.fileNameRegex) || "Any file"}>
        <div className="field"><span>Detected release</span>
          <Chips label="Detected release" options={CATEGORIES.map((c) => [c, CATEGORY_NAME[c]])} value={rule.categories} onChange={(c) => set((r) => ({ categories: flip(r.categories, c) }))} />
          <small className="muted">Worked out from the caption and file name. Leave empty to allow all.</small>
        </div>
        {rule.categories.length > 1 && <Toggle label="Must be all of these" hint="Otherwise any one is enough" value={rule.categoryMatchAll} onChange={(categoryMatchAll) => set({ categoryMatchAll })} />}
        <div className="pair"><Field label="Smallest, MB"><input {...number("minFileSizeBytes", 1e6, MB)} /></Field><Field label="Biggest, MB"><input {...number("maxFileSizeBytes", 1e6, MB)} placeholder="No limit" /></Field></div>
        <Field label="File name contains"><input {...text("fileNameContains", "x265, 10bit")} /></Field>
        <Field label="File name ends with"><input {...text("fileNameEndsWith", ".mkv, .mp4")} /></Field>
        <Field label="File name pattern" hint="Regular expression"><input {...text("fileNameRegex")} /></Field>
      </Section>

      <Section title="Sender" summary={SENDERS.find(([k]) => k === rule.senderFilter)![1]}>
        <Chips label="Sender" options={SENDERS} value={[rule.senderFilter]} onChange={(senderFilter) => set({ senderFilter })} />
        {rule.senderFilter === "SPECIFIC" && <Field label="User IDs" hint="Numbers, separated by commas"><input {...text("senderIds", "123456789")} /></Field>}
      </Section>

      <Section title="Caption" summary={!rule.copyMode ? 'Unchanged. Turn on "Send as a copy" to edit.' : hasEdits(rule) ? "Edited before sending" : "Unchanged"}>
        {!rule.copyMode && <button type="button" className="btn quiet" onClick={() => set({ copyMode: true })}>Turn on "Send as a copy"</button>}
        <Toggle label="Keep only the file name" hint="Drops links, tags, emoji and everything after the extension" value={rule.cleanFilenameCaption} onChange={(cleanFilenameCaption) => set({ cleanFilenameCaption })} />
        <Toggle label="Remove links" value={rule.removeLinks} onChange={(removeLinks) => set({ removeLinks })} />
        <Toggle label="Remove @usernames" value={rule.removeUsernames} onChange={(removeUsernames) => set({ removeUsernames })} />
        <Toggle label="Remove #hashtags" value={rule.removeHashtags} onChange={(removeHashtags) => set({ removeHashtags })} />
        <Toggle label="Remove emoji" value={rule.removeEmojis} onChange={(removeEmojis) => set({ removeEmojis })} />
        <Field label="Add at the top"><textarea {...text("headerText")} rows={2} /></Field>
        <Field label="Add at the bottom"><textarea {...text("footerText")} rows={2} /></Field>
        {rule.replacements.map((r, i) => {
          const patch = (p: Partial<typeof r>) => set((x) => ({ replacements: x.replacements.map((y, n) => (n === i ? { ...y, ...p } : y)) }));
          return (
            <div className="stack" key={i}>
              <div className="pair"><Field label="Find"><input value={r.find} onChange={(e) => patch({ find: e.target.value })} autoCapitalize="off" /></Field><Field label="Replace with"><input value={r.replace} onChange={(e) => patch({ replace: e.target.value })} /></Field></div>
              <div className="chips">
                <button type="button" className="chip" aria-pressed={r.regex} onClick={() => patch({ regex: !r.regex })}>Regex</button>
                <button type="button" className="chip" aria-pressed={r.caseSensitive} onClick={() => patch({ caseSensitive: !r.caseSensitive })}>Exact case</button>
                <button type="button" className="chip" onClick={() => set((x) => ({ replacements: x.replacements.filter((_, n) => n !== i) }))}>Remove</button>
              </div>
            </div>
          );
        })}
        <button type="button" className="btn quiet" onClick={() => set((r) => ({ replacements: [...r.replacements, { find: "", replace: "", regex: false, caseSensitive: false }] }))}>Add find and replace</button>
      </Section>

      <Section title="Schedule" summary={rule.scheduleEnabled ? `${toTime(rule.scheduleStartMinute)} to ${toTime(rule.scheduleEndMinute)}, ${rule.scheduleDaysMask === 127 ? "every day" : DAYS.filter((_, i) => rule.scheduleDaysMask & (1 << i)).join(" ")}` : "Any time"}>
        <Toggle label="Only at certain times" hint={`Goes by when a message was posted, in ${state.settings.timeZone.replace(/_/g, " ")} time`} value={rule.scheduleEnabled} onChange={(scheduleEnabled) => set({ scheduleEnabled })} />
        {rule.scheduleEnabled && <>
          <div className="pair"><Field label="From"><input type="time" value={toTime(rule.scheduleStartMinute)} onChange={(e) => set({ scheduleStartMinute: fromTime(e.target.value) })} /></Field><Field label="Until"><input type="time" value={toTime(rule.scheduleEndMinute)} onChange={(e) => set({ scheduleEndMinute: fromTime(e.target.value) })} /></Field></div>
          <div className="chips" role="group" aria-label="Days">{DAYS.map((d, i) => <button type="button" key={d} className="chip" aria-pressed={(rule.scheduleDaysMask & (1 << i)) !== 0} onClick={() => set((r) => ({ scheduleDaysMask: r.scheduleDaysMask ^ (1 << i) }))}>{d}</button>)}</div>
        </>}
      </Section>

      <Section title="Order and delivery" summary={join(rule.priority > 0 && `priority ${rule.priority}`, rule.exclusiveStop && "stops other rules", rule.delaySeconds > 0 && `${rule.delaySeconds}s delay`, rule.syncEdits && "copies edits", rule.syncDeletes && "copies deletions") || "Standard"}>
        <div className="pair"><Field label="Priority, 0–100" hint="Higher is checked first"><input {...number("priority", 100)} /></Field><Field label="Delay, seconds" hint="At least this long"><input {...number("delaySeconds", 120)} /></Field></div>
        <Toggle label="Stop after this rule" hint="Lower-priority rules won't see a message this rule forwards" value={rule.exclusiveStop} onChange={(exclusiveStop) => set({ exclusiveStop })} />
        <Field label="Retries if sending fails, 0–10"><input {...number("maxRetries", 10)} /></Field>
        <Toggle label="Copy later edits" hint={`For the last 100 messages.${rule.copyMode ? "" : ' Works with "Send as a copy".'}`} value={rule.syncEdits} onChange={(syncEdits) => set({ syncEdits })} />
        <Toggle label="Copy deletions" hint="Deletes the forwarded message when the original goes" value={rule.syncDeletes} onChange={(syncDeletes) => set({ syncDeletes })} />
      </Section>

      <TryIt rule={rule} timeZone={state.settings.timeZone} />
      {id !== "new" && <div className="actions">
        <button type="button" className="btn quiet" disabled={busy} onClick={() => run(() => leave("rules/duplicate", { id }, "Copy added, switched off"))}>Duplicate</button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => confirm(`Delete "${rule.name}"? This can't be undone.`) && run(() => leave("rules/delete", { id }, "Rule deleted"))}>Delete</button>
      </div>}
      <div className="savebar">{error && <p className="bad small" role="alert">{error}</p>}<button className="btn wide" disabled={busy}>{busy ? "Saving…" : "Save rule"}</button></div>
      {picking && <ChatPicker title={picking === "source" ? "Forward from" : "Forward to"} multi={picking === "target"} selected={picking === "source" ? (rule.source ? [rule.source.id] : []) : rule.targets.map((t) => t.id)}
        exclude={picking === "source" ? rule.targets.map((t) => t.id) : [rule.source?.id ?? ""]} onClose={() => setPicking(null)}
        onToggle={(c) => set((r) => (picking === "source" ? { source: c } : { targets: r.targets.some((t) => t.id === c.id) ? r.targets.filter((t) => t.id !== c.id) : [...r.targets, c] }))} />}
    </form>
  );
}

const TRY: [MsgKind, string][] = [["VIDEO", "Video"], ["DOCUMENT", "File"], ["PHOTO", "Photo"], ["AUDIO", "Audio"], ["TEXT", "Text"]];
function TryIt({ rule, timeZone }: { rule: Rule; timeZone: string }) {
  const [kind, setKind] = useState<MsgKind>("VIDEO");
  const [caption, setCaption] = useState("");
  const [fileName, setFileName] = useState("");
  const [size, setSize] = useState("500");
  const isFile = kind !== "TEXT" && kind !== "PHOTO";
  const msg: Msg = { id: 1, date: Date.now() / 1000, editDate: 0, text: caption, kind, fileName: isFile ? fileName : "", fileSize: isFile ? Number(size) * MB : 0, senderId: "", anonymous: true, verified: true, admin: true, noForwards: false, service: false };
  const filled = !!(caption || msg.fileName);
  const reason = filled ? rejection({ ...rule, senderFilter: "ANY" }, msg, timeZone) : null;
  const found = classify(msg).map((c) => CATEGORY_NAME[c]);
  return (
    <Section title="Try it" summary="Test a message without sending anything">
      <Chips label="Message type" options={TRY} value={[kind]} onChange={setKind} />
      <Field label={kind === "TEXT" ? "Message" : "Caption"}><textarea value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Paste a real one here" /></Field>
      {isFile && <><Field label="File name"><input value={fileName} onChange={(e) => setFileName(e.target.value)} placeholder="Harbour Lights (2021) 1080p.mkv" autoCapitalize="off" /></Field><Field label="Size, MB"><input type="number" inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value)} /></Field></>}
      {filled && <div className={`verdict ${reason ? "" : "yes"}`} role="status">
        <b>{reason ? `Skipped: ${reason}` : "Would be forwarded"}</b>{found.length > 0 && `\nDetected as: ${found.join(", ")}`}
        {!reason && hasEdits(rule) && `\n\n${editCaption(rule, msg.text, msg.fileName) || "(no caption)"}`}
      </div>}
      <p className="muted small">Uses the current time for the schedule and ignores the sender filter.</p>
    </Section>
  );
}

export function HistoryPage() {
  const { state, refresh, toast } = useApp();
  const [busy, run] = useAction();
  const sources = [...new Map(state.rules.filter((r) => r.enabled && r.source).map((r) => [r.source!.id, r.source!])).values()];
  const [sourceId, setSource] = useState(sources[0]?.id ?? "");
  const [range, setRange] = useState<Job["range"]>("LAST_N");
  const [count, setCount] = useState("200");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [order, setOrder] = useState<Job["order"]>("OLDEST");
  const { job, jobPaused } = state;
  const blocked = !!job && !job.dryRun && !state.power;
  const active = !!job && !job.done && !jobPaused && !blocked;

  // While this page is open it drives the import itself; otherwise the scheduled checks carry it on.
  const jobId = job?.id;
  useEffect(() => {
    if (!active) return;
    let live = true;
    (async () => {
      while (live) {
        const result = await api("job/step", {}).then((r) => r.result, () => "error");
        if (!live) return;
        await refresh();
        await new Promise((r) => setTimeout(r, result === "ok" ? 300 : 5000));
      }
    })();
    const poll = setInterval(refresh, 2500);
    return () => { live = false; clearInterval(poll); };
  }, [active, jobId, refresh]);

  const msgId = (s: string) => Number(/(\d+)\/?\s*(?:\?.*)?$/.exec(s.trim())?.[1] ?? 0);
  const start = (dryRun: boolean) => run(async () => { await api("job/start", { sourceId, range, count, from: msgId(from), to: msgId(to), order, dryRun }); await refresh(); });
  const control = (action: string) => run(async () => { await api("job/control", { action }); await refresh(); });
  const span = job ? Math.max(1, job.hi - job.lo + 1) : 1;
  const done = !job?.prepared ? 0 : job.done ? 1 : (job.order === "OLDEST" ? job.cursor - job.lo + 1 : job.hi + 1 - job.cursor) / span;

  return (
    <div className="page">
      <div className="bar"><a className="icon" href="#/rules" aria-label="Back to rules"><BackIcon /></a><h1>Import history</h1></div>
      {job ? (
        <div className="panel">
          <div><h2>{job.dryRun ? "Preview of" : "Importing"} {job.source.title}</h2>
            <p className="muted small" role="status">{job.error ? "Stopped" : job.done ? "Finished" : blocked ? "Waiting: forwarding is switched off" : jobPaused ? "Paused" : state.pausedUntil > Date.now() ? "Telegram asked for a pause. It continues by itself." : "Running. You can leave this page."}</p></div>
          {job.error && <p className="note err">{job.error}</p>}
          <progress value={Math.min(1, Math.max(0, done))} aria-label="Progress" />
          <div className="figures num"><div><strong>{job.sent}</strong><span className="muted small">{job.dryRun ? "would be sent" : "forwarded"}</span></div><div><strong>{job.skipped}</strong><span className="muted small">skipped</span></div>{!job.dryRun && <div><strong>{job.failed}</strong><span className="muted small">failed</span></div>}</div>
          <div className="actions">
            {!job.done && <button className="btn" disabled={busy} onClick={() => control(jobPaused ? "run" : "pause")}>{jobPaused ? "Resume" : "Pause"}</button>}
            {job.done && job.dryRun && !job.error && job.sent > 0 && <button className="btn" disabled={busy} onClick={() => run(async () => { await api("job/start", { ...job, sourceId: job.source.id, dryRun: false }); await refresh(); if (!state.power) toast("Turn forwarding on to start the import"); })}>Import these</button>}
            <button className="btn quiet" disabled={busy} onClick={() => (job.done || job.dryRun || confirm("Cancel this import and lose its place? Pause keeps it.")) && control("discard")}>{job.done ? "New import" : "Cancel"}</button>
          </div>
        </div>
      ) : !sources.length ? <div className="list"><div className="empty"><p className="muted">Turn on a rule first. Its filters decide which old messages are forwarded.</p><a className="btn" href="#/rules">Go to rules</a></div></div> : (
        <div className="panel">
          <p className="muted">Forwards messages that are already in a chat, using all your active rules for it.</p>
          <Field label="Chat"><select value={sourceId} onChange={(e) => setSource(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></Field>
          <div className="field"><span>How far back</span><Chips label="How far back" options={[["LAST_N", "Latest messages"], ["NEW", "Since last time"], ["RANGE", "Between two"], ["ALL", "Everything"]]} value={[range]} onChange={setRange} /></div>
          {range === "LAST_N" && <Field label="How many"><input type="number" inputMode="numeric" min={1} value={count} onChange={(e) => setCount(e.target.value)} /></Field>}
          {range === "RANGE" && <><Field label="First message" hint="A message link or number. Empty means the oldest."><input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="https://t.me/c/123/1200" /></Field><Field label="Last message" hint="Empty means the newest."><input value={to} onChange={(e) => setTo(e.target.value)} /></Field></>}
          <div className="field"><span>Order</span><Chips label="Order" options={[["OLDEST", "Oldest first"], ["NEWEST", "Newest first"]]} value={[order]} onChange={setOrder} /></div>
          <div className="actions"><button className="btn" disabled={busy} onClick={() => start(true)}>Preview</button><button className="btn quiet" disabled={busy || !state.power} onClick={() => start(false)}>Import now</button></div>
          {!state.power && <p className="muted small">Previews always work. Importing needs forwarding switched on.</p>}
        </div>
      )}
    </div>
  );
}
