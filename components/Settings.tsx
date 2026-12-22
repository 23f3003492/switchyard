"use client";
import qrcode from "qrcode-generator";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LogEntry, Settings } from "@/lib/types";
import { dayKey } from "./Home";
import { ago, api, Chips, Field, LogRow, Panel, Toggle, useAction, useApp } from "./ui";

export const REPO = "https://github.com/23f3003492/switchyard";

export function ActivityPage() {
  const { state, refresh } = useApp();
  const [busy, run] = useAction();
  const [show, setShow] = useState<LogEntry["status"] | "all">("all");
  const logs = state.logs.filter((l) => show === "all" || l.status === show);
  const { timeZone } = state.settings;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.now() - (6 - i) * 86_400_000);
    return { name: d.toLocaleDateString([], { weekday: "short", timeZone }), sent: state.stats.days[dayKey(timeZone, d)]?.sent ?? 0 };
  });
  const top = Math.max(1, ...days.map((d) => d.sent));
  return (
    <div className="page">
      <div className="bar"><h1>Activity</h1>{state.logs.length > 0 && <button className="btn quiet" disabled={busy} onClick={() => confirm("Clear the activity list? Totals stay.") && run(async () => { await api("logs/clear", {}); await refresh(); })}>Clear</button>}</div>
      <Panel title="Forwarded in the last 7 days"><div className="bars num">{days.map((d, i) => <div key={i}><span>{d.sent}</span><i style={{ height: `${(d.sent / top) * 65}%` }} /><span>{d.name}</span></div>)}</div></Panel>
      <Chips label="Show" options={[["all", "All"], ["sent", "Forwarded"], ["skipped", "Skipped"], ["failed", "Failed"]]} value={[show]} onChange={setShow} />
      <div className="list">{logs.length ? logs.map((l, i) => <LogRow key={i} entry={l} />) : <p className="empty muted">Nothing here yet.</p>}</div>
    </div>
  );
}

type Theme = "system" | "light" | "dark";

export function SettingsPage() {
  const { state, refresh, toast } = useApp();
  const [busy, run] = useAction();
  const file = useRef<HTMLInputElement>(null);
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => { const t = localStorage.theme; if (t === "light" || t === "dark") setTheme(t); }, []);
  const s = state.settings;
  const save = (patch: Partial<Settings>) => run(async () => { await api("settings", patch); await refresh(); });
  const pickTheme = (t: Theme) => {
    setTheme(t);
    if (t === "system") { delete localStorage.theme; delete document.documentElement.dataset.theme; } else document.documentElement.dataset.theme = localStorage.theme = t;
  };

  const exportRules = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ app: "switchyard", version: 1, rules: state.rules }, null, 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "switchyard-rules.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importRules = (f?: File) => f && run(async () => {
    let data: unknown;
    try { data = JSON.parse(await f.text()); } catch { throw new Error("That file isn't valid JSON."); }
    const r = await api("rules/import", data);
    await refresh();
    toast(`${r.added} ${r.added === 1 ? "rule" : "rules"} imported${r.incomplete ? `. ${r.incomplete} still need a chat.` : ""}`);
  });
  const erase = () => confirm("Erase your Telegram login, rules, activity and forwarding history? This can't be undone.") && run(async () => {
    const { ended } = await api("erase", {});
    await refresh();
    toast(ended ? "Everything was erased" : "Erased here. Also end the Switchyard session in Telegram → Settings → Devices.");
  });
  const seconds = (n: number) => (n === 0 ? "No hold" : n < 60 ? `${n} seconds` : `${n / 60} min`);

  return (
    <div className="page">
      <h1>Settings</h1>
      <Telegram />
      <Schedule />
      <Panel title="Forwarding">
        <Toggle label="Catch up after being off" hint="When you switch back on, also forward what was posted in the meantime" value={s.catchUp} onChange={(catchUp) => save({ catchUp })} />
        <div className="field"><span>Never send the same message twice</span>
          <Chips label="Duplicate protection" options={[["RULE", "Per rule"], ["DESTINATION", "Per destination"], ["OFF", "Off for imports"]]} value={[s.dedupe]} onChange={(dedupe) => save({ dedupe })} />
          <small className="muted">{{ RULE: "Each rule sends a message once.", DESTINATION: "A chat never gets the same message or file twice, whichever rule or source it came from.", OFF: "Importing the same history again sends it again." }[s.dedupe]}</small>
        </div>
        <Field label="Pause between messages" hint="Longer is safer. Telegram limits accounts that send too fast.">
          <select value={s.minIntervalMs} onChange={(e) => save({ minIntervalMs: Number(e.target.value) })}>{[...new Set([600, 1200, 2000, 3000, 5000, 10000, s.minIntervalMs])].sort((a, b) => a - b).map((ms) => <option key={ms} value={ms}>{ms / 1000} seconds</option>)}</select></Field>
        <Field label="Hold new messages for">
          <select value={s.globalDelaySeconds} onChange={(e) => save({ globalDelaySeconds: Number(e.target.value) })}>{[...new Set([0, 30, 60, 300, 600, s.globalDelaySeconds])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{seconds(n)}</option>)}</select></Field>
        <Field label="Time zone"><select value={s.timeZone} onChange={(e) => save({ timeZone: e.target.value })}>{[...new Set([s.timeZone, "UTC", ...Intl.supportedValuesOf("timeZone")])].map((z) => <option key={z}>{z}</option>)}</select></Field>
      </Panel>
      <Panel title="Back up rules">
        <p className="muted">Saves your rules to a file, or loads one.</p>
        <div className="actions"><button className="btn quiet" disabled={!state.rules.length} onClick={exportRules}>Export</button><button className="btn quiet" disabled={busy} onClick={() => file.current?.click()}>Import</button></div>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { importRules(e.target.files?.[0]); e.target.value = ""; }} />
      </Panel>
      <Panel title="On your phone">
        <p className="muted">Open this page on your phone, then choose Add to Home Screen from the browser menu (Share on iPhone). On Android, hold the icon to switch forwarding on or off.</p>
        <div className="field"><span>Appearance</span><Chips<Theme> label="Appearance" options={[["system", "Same as device"], ["light", "Light"], ["dark", "Dark"]]} value={[theme]} onChange={pickTheme} /></div>
      </Panel>
      <Panel title="Your data">
        <p className="muted">Everything lives in your own Vercel project and database. Nobody else runs a server for it. <a href={REPO} target="_blank" rel="noreferrer">Read the source</a></p>
        <div className="actions"><button className="btn quiet" onClick={() => run(async () => { await api("logout", {}); await refresh(); })}>Lock this device</button><button className="btn danger" disabled={busy} onClick={erase}>Erase everything</button></div>
      </Panel>
    </div>
  );
}

function Schedule() {
  const { state, toast } = useApp();
  const url = location.origin + state.cronPath;
  const ok = Date.now() - state.beat < 15 * 60_000;
  const copy = () => navigator.clipboard.writeText(url).then(() => toast("Address copied"), () => toast("Couldn't copy. Select the address instead."));
  return (
    <Panel title="Automatic checks">
      <p className={ok ? "" : "muted"}>{ok ? `Working. Last one ${ago(state.beat)}.` : state.beat ? `Stopped. Last one ${ago(state.beat)}.` : "Not set up yet. Without them, messages are only forwarded when you tap Check now."}</p>
      <details open={!state.beat}><summary className="label" style={{ cursor: "pointer" }}>How to set it up</summary>
        <div className="stack" style={{ marginTop: ".75rem" }}>
          <ol><li>Make a free account at <a href="https://cron-job.org" target="_blank" rel="noreferrer">cron-job.org</a>.</li><li>Create a cronjob with the address below.</li><li>Run it every 5 minutes and save.</li></ol>
          <code>{url}</code>
          <div className="actions"><button className="btn quiet" onClick={copy}>Copy address</button></div>
          <p className="muted small">Keep this address private. It can only start a check, never change or read anything.</p>
          <p className="muted small">Five minutes fits Vercel's free plan. You can try 2 minutes, but watch Active CPU on Vercel's Usage page: going over 4 hours a month can pause your account.</p>
        </div>
      </details>
    </Panel>
  );
}

function Qr({ value }: { value: string }) {
  const code = qrcode(0, "M"); code.addData(value); code.make();
  return <div className="qr" role="img" aria-label="Login QR code" dangerouslySetInnerHTML={{ __html: code.createSvgTag({ scalable: true, margin: 0 }) }} />;
}

function Telegram() {
  const { state, refresh, toast } = useApp();
  const [busy, run] = useAction();
  const [form, setForm] = useState({ apiId: "", apiHash: "", phone: "", code: "", password: "" });
  const t = state.telegram;
  const field = (k: keyof typeof form) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });
  const send = (path: string, body: unknown) => run(async () => { await api(path, body); setForm((f) => ({ ...f, code: "", password: "" })); await refresh(); });
  const submit = (path: string, body: unknown) => (e: FormEvent) => { e.preventDefault(); send(path, body); };
  const reset = () => run(async () => {
    const { ended } = await api("telegram/logout", {});
    await refresh();
    if (!ended) toast("Removed here. Also end the Switchyard session in Telegram → Settings → Devices.");
  });

  // Each call either refreshes the code or notices that it has been scanned.
  useEffect(() => {
    if (t.stage !== "qr") return;
    let live = true;
    (async () => { while (live) { await new Promise((r) => setTimeout(r, 4000)); if (!live) return; await api("telegram/qr", {}).catch(() => {}); if (live) await refresh(); } })();
    return () => { live = false; };
  }, [t.stage, refresh]);

  if (t.stage === "ready") return <Panel title="Telegram"><p>Connected as {t.me}</p>{!state.demo && <div><button className="btn danger" disabled={busy} onClick={() => confirm("Disconnect Telegram? Forwarding stops. Your rules stay.") && reset()}>Disconnect</button></div>}</Panel>;
  if (t.stage === "qr") return (
    <Panel title="Scan this with Telegram">
      <p className="muted">On your phone, open Telegram, go to Settings, then Devices, and choose to link a new device.</p>
      {t.qr && <><Qr value={t.qr} /><a className="btn quiet" href={t.qr}>Using your phone? Open Telegram</a></>}
      <button className="btn quiet" disabled={busy} onClick={reset}>Use a phone number instead</button>
    </Panel>
  );
  if (t.stage === "code") return (
    <form className="panel" onSubmit={submit("telegram/code", { code: form.code })}><h2>Enter the code</h2>
      <p className="muted">{t.viaApp ? "Telegram sent it as a message in your Telegram app." : `Telegram sent it to ${t.phone}.`}</p>
      <Field label="Login code"><input {...field("code")} inputMode="numeric" autoComplete="one-time-code" autoFocus /></Field>
      <div className="actions"><button className="btn" disabled={busy || !form.code}>{busy ? "Checking…" : "Continue"}</button><button type="button" className="btn quiet" disabled={busy} onClick={reset}>Start again</button></div>
    </form>
  );
  if (t.stage === "password") return (
    <form className="panel" onSubmit={submit("telegram/password", { password: form.password })}><h2>Two-step verification</h2>
      <Field label="Telegram password" hint={t.hint ? `Your hint: ${t.hint}` : undefined}><input {...field("password")} type="password" autoComplete="off" autoFocus /></Field>
      <div className="actions"><button className="btn" disabled={busy || !form.password}>{busy ? "Checking…" : "Connect"}</button><button type="button" className="btn quiet" disabled={busy} onClick={reset}>Start again</button></div>
    </form>
  );
  const keys = !!form.apiId && !!form.apiHash;
  return (
    <form className="panel" onSubmit={submit("telegram/start", form)}><h2>Connect Telegram</h2>
      <p className="muted">Get an API ID and hash from <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">my.telegram.org</a>. Your login is encrypted before it's stored in your own database.</p>
      <Field label="API ID"><input {...field("apiId")} inputMode="numeric" autoComplete="off" /></Field>
      <Field label="API hash"><input {...field("apiHash")} autoComplete="off" autoCapitalize="off" spellCheck={false} /></Field>
      <Field label="Phone number" hint="With country code"><input {...field("phone")} type="tel" autoComplete="tel" placeholder="+91 98765 43210" /></Field>
      <div className="actions"><button className="btn" disabled={busy || !keys || !form.phone}>{busy ? "Connecting…" : "Send login code"}</button><button type="button" className="btn quiet" disabled={busy || !keys} onClick={() => send("telegram/qr", form)}>Log in with a QR code</button></div>
    </form>
  );
}
