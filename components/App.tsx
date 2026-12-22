"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, AppContext, type AppState } from "./ui";
import Home from "./Home";
import { HistoryPage, RuleEditor, RulesPage } from "./Rules";
import { ActivityPage, SettingsPage } from "./Settings";

type Remote = AppState | { status: "locked" } | { status: "setup"; missing: string[] };

const TABS = [
  ["", "Home", "M4 11l8-7 8 7v9h-5v-6H9v6H4z"],
  ["rules", "Rules", "M3 12h5c4 0 4-6 8-6h4m-3-3 3 3-3 3M8 12c4 0 4 6 8 6h4m-3-3 3 3-3 3"],
  ["activity", "Activity", "M4 6h16M4 12h16M4 18h10"],
  ["settings", "Settings", "M4 7h8m4 0h4M4 17h4m4 0h8M14 4.5v5M10 14.5v5"],
] as const;

export default function App() {
  const [remote, setRemote] = useState<Remote | null>(null);
  const [failed, setFailed] = useState("");
  const [hash, setHash] = useState("");
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flipping = useRef(0);
  const wanted = useRef(false);

  const toast = useCallback((text: string) => { setMessage(text); clearTimeout(timer.current); timer.current = setTimeout(() => setMessage(""), 4500); }, []);
  const refresh = useCallback(async () => {
    try {
      const next = await api<Remote>("state");
      // Don't let a slow poll undo a switch the user has just flipped.
      if (next.status === "ok" && flipping.current) next.power = wanted.current;
      setRemote(next); setFailed("");
    } catch (e) { setFailed((e as Error).message); }
  }, []);

  const setPower = useCallback((on: boolean) => {
    const show = (power: boolean) => setRemote((r) => (r?.status === "ok" ? { ...r, power } : r));
    wanted.current = on; flipping.current++; show(on);
    navigator.vibrate?.(15);
    api("power", { on }).then(() => { flipping.current--; if (on) api("tick", {}).then(refresh, () => {}); },
      (e) => { flipping.current--; show(!on); toast(`Still ${on ? "off" : "on"}. ${e.message}`); });
  }, [refresh, toast]);

  useEffect(() => {
    const read = () => { setHash(location.hash.replace(/^#\/?/, "")); scrollTo(0, 0); };
    read(); addEventListener("hashchange", read);
    refresh();
    const poll = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 10_000);
    const seen = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", seen);
    return () => { removeEventListener("hashchange", read); clearInterval(poll); document.removeEventListener("visibilitychange", seen); };
  }, [refresh]);

  // Home screen shortcuts. Only honoured inside the installed app, so a web link can't flip the switch.
  const ready = remote?.status === "ok";
  useEffect(() => {
    if (!ready) return;
    const want = new URLSearchParams(location.search).get("power");
    if (!want) return;
    history.replaceState(null, "", "/");
    if (matchMedia("(display-mode: standalone)").matches && (want === "on" || want === "off")) { setPower(want === "on"); toast(`Forwarding turned ${want}`); }
  }, [ready, setPower, toast]);

  // Schedules need the owner's time zone; take it from the first device used.
  const zone = remote?.status === "ok" ? remote.settings.timeZone : null;
  useEffect(() => {
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone === "UTC" && mine && mine !== "UTC") api("settings", { timeZone: mine }).then(refresh, () => {});
  }, [zone, refresh]);

  if (!remote) return <div className="gate"><p className="muted" role="status">{failed || "Opening…"}</p>{failed && <button className="btn" onClick={refresh}>Try again</button>}</div>;
  if (remote.status === "setup") return <Setup missing={remote.missing} />;
  if (remote.status === "locked") return <Lock onOpen={refresh} />;

  const [tab, id] = hash.split("/");
  return (
    <AppContext.Provider value={{ state: remote, refresh, toast, setPower }}>
      <div className="shell">
        <nav className="tabs" aria-label="Main">
          <span className="mark"><img src="/icon.svg" alt="" />Switchyard</span>
          {TABS.map(([key, name, d]) => (
            <a key={key} href={`#/${key}`} aria-current={(tab === "history" ? "rules" : tab) === key ? "page" : undefined}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{<path d={d} />}</svg>{name}
            </a>
          ))}
        </nav>
        <main>
          {tab === "rules" ? (id ? <RuleEditor key={id} id={id} /> : <RulesPage />) : tab === "history" ? <HistoryPage />
            : tab === "activity" ? <ActivityPage /> : tab === "settings" ? <SettingsPage /> : <Home />}
        </main>
        <div role="status">{message && <div className="toast">{message}</div>}</div>
      </div>
    </AppContext.Provider>
  );
}

function Lock({ onOpen }: { onOpen: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await api("login", { password }); await onOpen(); } catch (x) { setError((x as Error).message); }
    setBusy(false);
  };
  return (
    <form className="gate" onSubmit={submit}>
      <img src="/icon.svg" alt="" /><h1>Switchyard</h1>
      <label className="field"><span>Password</span><input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {error && <p className="bad" role="alert">{error}</p>}
      <button className="btn" disabled={busy || !password}>{busy ? "Opening…" : "Open"}</button>
    </form>
  );
}

function Setup({ missing }: { missing: string[] }) {
  const [secret, setSecret] = useState("");
  useEffect(() => setSecret([...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")), []);
  return (
    <div className="gate">
      <img src="/icon.svg" alt="" /><h1>Almost there</h1>
      <p>This deployment still needs {missing.length > 1 ? "two things" : "one thing"} from your Vercel project:</p>
      <ol>
        {missing.includes("database") && <li><b>A database.</b> Open Storage, create an Upstash Redis database on the free plan and connect it to this project.</li>}
        {missing.includes("secrets") && <li><b>Two environment variables.</b> <span>APP_PASSWORD is what you type to open the app, 8 characters or more. APP_SECRET is random text. This one was made just now in your browser:</span><code>{secret}</code></li>}
      </ol>
      <p className="muted">Then redeploy and reload this page.</p>
    </div>
  );
}
