"use client";
import { ago, api, LogRow, useAction, useApp } from "./ui";

export const dayKey = (timeZone: string, at = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export default function Home() {
  const { state, setPower, refresh, toast } = useApp();
  const [busy, run] = useAction();
  const { power, rules, settings, telegram, missed, job } = state;
  const active = rules.filter((r) => r.enabled).length;
  const today = state.stats.days[dayKey(settings.timeZone)] ?? { sent: 0, failed: 0, skipped: 0 };
  const signedIn = telegram.stage === "ready";
  const waiting = state.pausedUntil > Date.now();
  // Only the scheduler updates `beat`, so this notices when it was never set up or has stopped.
  const unscheduled = Date.now() - state.beat > 15 * 60_000;
  const todo = [
    { done: signedIn, text: "Connect your Telegram account", href: "#/settings" },
    { done: rules.length > 0, text: "Add your first rule", href: "#/rules/new" },
    { done: state.beat > 0 || state.demo, text: "Set up automatic checks", href: "#/settings" },
  ].filter((s) => !s.done);

  const status = !power ? "Nothing is being forwarded" : !signedIn ? "Waiting for your Telegram account" : !active ? "On, but no rule is active" : `Forwarding with ${active} ${active === 1 ? "rule" : "rules"}`;
  const check = () => run(async () => {
    const { result } = await api("tick", {});
    await refresh();
    toast(({ ok: "Checked for new messages", busy: "A check is already running", waiting: "Telegram asked for a pause", idle: "No active rule to check", off: "Forwarding is off", "signed-out": "Connect Telegram first" } as Record<string, string>)[result] ?? "The check failed");
  });

  return (
    <div className="home">
      <button type="button" className="switch" role="switch" aria-checked={power} aria-label="Forwarding" onClick={() => setPower(!power)}>
        <span>{status}</span>
        <span className="word" aria-hidden>{power ? "On" : "Off"}</span>
        <span className="track" aria-hidden><b>{power ? "Turn off" : ""}</b><b>{power ? "" : "Turn on"}</b><span className="thumb" /></span>
      </button>
      <div className="page">
        <h1 className="sr">Home</h1>
        {state.lastError && <p className="note err">{state.lastError}</p>}
        {todo.length > 0 ? (
          <section><div className="head"><h2>Finish setting up</h2></div>
            <div className="list">{todo.map((s) => <a className="row" key={s.text} href={s.href}><span className="grow">{s.text}</span><span aria-hidden>→</span></a>)}</div>
          </section>
        ) : power && unscheduled && !state.demo && <p className="note">Automatic checks stopped {ago(state.beat)}. <a href="#/settings">Check the schedule</a></p>}
        {missed.length > 0 && power && (!job || job.done) && (
          <section className="panel">
            <div><h2>Messages came in while this was off</h2><p className="muted small">In {missed.map((id) => rules.find((r) => r.source?.id === id)?.source?.title).filter(Boolean).slice(0, 3).join(", ")}{missed.length > 3 && ` and ${missed.length - 3} more`}</p></div>
            <div><button className="btn" disabled={busy} onClick={() => run(async () => { await api("job/catchup", {}); await refresh(); location.hash = "#/history"; })}>Forward them now</button></div>
          </section>
        )}

        <section className="stack">
          <div className="figures num">
            <div><strong>{today.sent}</strong><span className="muted small">forwarded today</span></div>
            <div><strong>{today.skipped}</strong><span className="muted small">skipped</span></div>
            <div><strong className={today.failed ? "bad" : ""}>{today.failed}</strong><span className="muted small">failed</span></div>
          </div>
          <div className="bar">
            <span className="muted small grow">{waiting ? `Paused by Telegram until ${new Date(state.pausedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : `Last check: ${ago(state.lastRun)}`}</span>
            <button type="button" className="btn quiet" disabled={busy || !power} onClick={check}>{busy ? "Checking…" : "Check now"}</button>
          </div>
        </section>

        <section>
          <div className="head"><h2>Recent activity</h2>{state.logs.length > 0 && <a className="text" href="#/activity">See all</a>}</div>
          <div className="list">{state.logs.length ? state.logs.slice(0, 5).map((l, i) => <LogRow key={i} entry={l} />) : <p className="empty muted">Forwarded messages will show up here.</p>}</div>
        </section>
      </div>
    </div>
  );
}
