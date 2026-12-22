"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Chat, Counter, Job, LogEntry, Rule, Settings } from "@/lib/types";

export interface AppState {
  status: "ok"; demo: boolean; power: boolean; settings: Settings; rules: Rule[]; logs: LogEntry[];
  stats: { rules: Record<string, Counter>; days: Record<string, Counter> };
  missed: string[]; lastRun: number; lastError: string; pausedUntil: number; beat: number; job: Job | null; jobPaused: boolean;
  telegram: { stage: "none" | "code" | "qr" | "password" | "ready"; me?: string; phone?: string; hint?: string; viaApp?: boolean; qr?: string };
  cronPath: string;
}

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch { throw new Error("You're offline. Check your connection."); }
  const data = await res.json().catch(() => ({ error: "The server didn't answer properly. Try again." }));
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

interface Ctx { state: AppState; refresh: () => Promise<void>; toast: (text: string) => void; setPower: (on: boolean) => void }
export const AppContext = createContext<Ctx>(null!);
export const useApp = () => useContext(AppContext);

/** Runs an action with a busy flag and shows any error as a toast. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return [busy, run] as const;
}

export function ago(t: number): string {
  if (!t) return "never";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function BackIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 12H5m6-6-6 6 6 6" /></svg>;
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel"><h2>{title}</h2>{children}</section>;
}

export function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={value} className="toggle" onClick={() => onChange(!value)}>
      <span className="grow"><span className="label">{label}</span>{hint && <span className="muted small" style={{ display: "block" }}>{hint}</span>}</span>
      <span className="pill" />
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small className="muted">{hint}</small>}</label>;
}

export function Chips<T extends string>({ label, options, value, onChange }: { label: string; options: [T, string][]; value: T[]; onChange: (v: T) => void }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map(([k, name]) => <button type="button" key={k} className="chip" aria-pressed={value.includes(k)} onClick={() => onChange(k)}>{name}</button>)}
    </div>
  );
}

const STATUS = { sent: "Forwarded", skipped: "Skipped", failed: "Failed", info: "Note" };
export function LogRow({ entry }: { entry: LogEntry }) {
  return (
    <div className="row">
      <span className={`dot ${entry.status}`} role="img" aria-label={STATUS[entry.status]} />
      <div className="grow">
        <div className="clip">{entry.link ? <a href={entry.link} target="_blank" rel="noreferrer">{entry.text}</a> : entry.text}</div>
        <div className="muted small">{entry.reason && <><span className={entry.status === "failed" ? "bad" : ""}>{entry.reason}</span>{" · "}</>}{entry.route}{entry.rule && ` · ${entry.rule}`}</div>
      </div>
      <span className="muted small" style={{ flex: "none" }}>{ago(entry.t)}</span>
    </div>
  );
}

type Filter = "all" | Chat["kind"];
const KIND_NAME = { user: "Private chat", group: "Group", channel: "Channel" };
const kindOf = (c: Chat) => (c.kind === "channel" && !c.broadcast ? "group" : c.kind);

/** Picks one source, or any number of destinations. */
export function ChatPicker({ title, multi, selected, exclude, onToggle, onClose }: { title: string; multi?: boolean; selected: string[]; exclude: string[]; onToggle: (c: Chat) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [looking, setLooking] = useState(false);
  const load = (refresh: boolean) => { setChats(null); setError(""); api<Chat[]>("chats", { refresh }).then(setChats, (e) => setError(e.message)); };
  useEffect(() => { ref.current?.showModal(); load(false); }, []);
  const q = query.trim();
  const shown = (chats ?? []).filter((c) => !exclude.includes(c.id) && (!multi || c.canPost !== false) && (filter === "all" || kindOf(c) === filter) && (c.title.toLowerCase().includes(q.toLowerCase()) || c.id === q));
  const address = /^(-?\d{5,}|@\w{4,}|(https?:\/\/)?t\.me\/\w+)/i.test(q);
  const lookUp = async () => {
    setLooking(true); setError("");
    try { const c = await api<Chat>("chats/find", { query: q }); setChats((l) => [c, ...(l ?? []).filter((x) => x.id !== c.id)]); setQuery(c.title); setFilter("all"); } catch (e) { setError((e as Error).message); }
    setLooking(false);
  };
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()} aria-label={title}>
      <header>
        <div className="bar"><h2 className="grow">{title}</h2><button type="button" className="btn quiet" onClick={() => ref.current?.close()}>{multi && selected.length ? `Done (${selected.length})` : "Close"}</button></div>
        <label className="field"><span className="sr">Search chats</span><input type="search" placeholder="Name, @username or link" value={query} onChange={(e) => setQuery(e.target.value)} autoCapitalize="off" /></label>
        <Chips<Filter> label="Show" options={[["all", "All"], ["channel", "Channels"], ["group", "Groups"], ["user", "Private"]]} value={[filter]} onChange={setFilter} />
      </header>
      <div className="scroll list">
        {error && <p className="note err" role="alert" style={{ borderRadius: 0 }}>{error}</p>}
        {!chats && !error && <p className="empty muted">Loading your chats…</p>}
        {shown.map((c) => {
          const on = selected.includes(c.id);
          return <button type="button" key={c.id} className="row" aria-pressed={on} onClick={() => { onToggle(c); if (!multi) ref.current?.close(); }}><span className="grow"><span className="clip">{c.title}</span><span className="muted small">{KIND_NAME[kindOf(c)]}</span></span>{on && <span aria-hidden>✓</span>}</button>;
        })}
        {(chats || error) && <div className="empty">
          {address && !shown.length ? <button type="button" className="btn" disabled={looking} onClick={lookUp}>{looking ? "Looking it up…" : "Look it up on Telegram"}</button>
            : <p className="muted small">{shown.length ? "Joined a chat recently?" : multi ? "No matching chats you can post in." : "No matching chats."}</p>}
          <button type="button" className="btn quiet" onClick={() => load(true)}>Reload chats</button>
        </div>}
      </div>
    </dialog>
  );
}
