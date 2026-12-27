import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Catalog, type Printer, type QueueCard, type QueueLane, type Room, type RoomPrinter, type UserCan } from "../api";
import { fmtTime } from "../format";
import { poll } from "../poll";
import PlateButton from "./PlateButton";
import { Harry } from "./Brand";
import FilamentPage from "./FilamentPage";
import { StaffControls, StaffQueue, type Act } from "./RoomStaff";

const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const LABEL: Record<RoomPrinter["show"], string> = { free: "Free", printing: "Printing", paused: "Paused", starting: "Starting", collect: "Collect", failed: "Failed",
  check: "Check plate", attention: "Out of order", maintenance: "Maintenance", offline: "Offline" };

/** What the person standing at this printer needs to know, in one line. */
function line(p: RoomPrinter, now: number): string {
  switch (p.show) {
    case "printing": return p.eta ? `Done about ${clock(p.eta)}` : "Printing";
    case "paused": return "Paused: check the printer";
    case "starting": return p.note ? `Cannot start: ${p.note}` : "Getting ready to print";
    case "collect": return p.since && now - p.since > 300 ? `Ready for ${Math.round((now - p.since) / 60) < 90 ? `${Math.round((now - p.since) / 60)} min` : `${Math.round((now - p.since) / 3600)} h`}: take it off the plate` : "Ready: take it off the plate";
    case "failed": return "The print failed: take it off the plate";
    case "check": return "Is the plate empty?";
    case "attention": return p.note ? `${p.note[0].toUpperCase()}${p.note.slice(1)}` : "An operator needs to look at it";
    case "maintenance": return p.note || "Back soon";
    case "offline": return "Switched off or not connected";
    default: return "Ready for the next print";
  }
}

/** `staff` adds to each card, `queue` replaces the plain list of what is next, and `drop` makes a card take a dragged print. */
export function RoomBoard({ data, onCleared, staff, queue, drop }: { data: Room; onCleared?: () => void; staff?: (p: RoomPrinter) => ReactNode; queue?: ReactNode;
  drop?: { over: (id: string) => string | null; onDrop: (id: string) => void; active: boolean } }) {
  return (
    <div className="room">
      <section className="room-grid" aria-label="Printers">
        {data.printers.map((p) => (
          <article key={p.id} className={`rp rp-${p.show}${p.mine ? " mine" : ""}${drop?.active ? (drop.over(p.id) ? " no-drop" : " can-drop") : ""}`} aria-label={`${p.name}: ${LABEL[p.show]}`}
            onDragOver={(e) => { if (drop?.active && !drop.over(p.id)) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); drop?.onDrop(p.id); }}>
            <header><h2>{p.name}</h2><span className="rp-state">{LABEL[p.show]}</span></header>
            {(p.mine || p.who.length > 0) && <p className="rp-who">{p.mine ? "Yours" : p.who.join(" + ")}</p>}
            {p.percent != null && <div className="rp-bar" role="progressbar" aria-label="Print progress" aria-valuenow={p.percent} aria-valuemin={0} aria-valuemax={100}><b style={{ width: `${p.percent}%` }} /></div>}
            <p className="rp-line">{p.percent != null && <b>{p.percent}% </b>}{line(p, data.at)}</p>
            <div className="rp-foot">
              <span className="rp-loaded">{p.loaded.map((t, i) => <span key={i} title={`${t.name} ${t.material}`}><i style={{ background: t.colour }} aria-hidden="true" />{t.material}</span>)}{!p.loaded.length && p.show !== "offline" && <span>No filament reported</span>}</span>
              {onCleared && p.can_clear && <PlateButton printerId={p.id} seenAt={p.bed_at} label={p.mine ? "I have taken it" : "Plate is empty"} onDone={onCleared} />}
            </div>
            {staff?.(p)}
          </article>
        ))}
        {!data.printers.length && <div className="empty-state"><Harry height={48} /><p>No printers yet.</p></div>}
      </section>
      {queue ?? <section className="room-next" aria-label="Next up">
        <h2>Next up <span>{data.waiting}</span></h2>
        {data.next.length ? <ol>{data.next.map((n) => <li key={n.id} className={n.mine ? "mine" : ""}><b>{n.mine ? "You" : n.who}</b><span>{n.what}</span><span>{fmtTime(n.time_s)}</span></li>)}</ol>
          : <p>Nothing waiting. A new print can start straight away on a free printer.</p>}
        {data.waiting > data.next.length && <p>and {data.waiting - data.next.length} more</p>}
      </section>}
    </div>
  );
}

type Props = { can: UserCan; tab: string | null; catalog: Catalog | null; printers: Printer[]; onPrintersChanged: () => void; onOpenJob: (id: string) => void };

/** The print room for everyone signed in: whose print is where, and one button to free a printer. Staff run the room from the same
 *  page: controls on each card, the queue beside them, and the spools behind a tab. */
export default function RoomPage({ can, tab, catalog, printers, onPrintersChanged, onOpenJob }: Props) {
  const [data, setData] = useState<Room | null>(null);
  const [lanes, setLanes] = useState<QueueLane[] | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [drag, setDragState] = useState<QueueCard | null>(null);
  const dragging = useRef(false);                     // the list must not move under someone's hand
  const setDrag = (c: QueueCard | null) => { dragging.current = !!c; setDragState(c); };
  const load = useCallback(() => {
    if (dragging.current) return;
    api.room().then((d) => { setData(d); setErr(""); }).catch((e) => setErr(e.message));
    if (can.queue) api.queueBoard().then((q) => { if (!dragging.current) setLanes(q.lanes); }).catch(() => {});
  }, [can.queue]);
  useEffect(() => poll(load, 5000), [load]);
  useEffect(() => { if (!msg?.ok) return; const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); }, [msg]);
  const act: Act = async (fn, ok) => {
    try { await fn(); setMsg(ok ? { ok: true, text: ok } : null); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    load(); onPrintersChanged();
  };
  const name = (id: string) => lanes?.find((l) => l.id === id)?.name ?? "the printer";
  const move = (c: QueueCard, lane: string, index: number) => act(() => api.queueMove(c.id, lane, index), lane === "pool" ? undefined : `${c.name} goes to ${name(lane)} next`);
  const spools = tab === "spools" && can.filament;
  const tabs = can.filament && (
    <div className="seg room-tabs" role="tablist" aria-label="Print room">
      <button role="tab" aria-selected={!spools} className={spools ? "" : "on"} onClick={() => { window.location.hash = "/room"; }}>Printers</button>
      <button role="tab" aria-selected={spools} className={spools ? "on" : ""} onClick={() => { window.location.hash = "/room/spools"; }}>Spools</button>
    </div>
  );
  if (spools) return <>{tabs}<FilamentPage catalog={catalog} printers={printers} /></>;
  if (!data) return err ? <p className="form-error">{err}</p> : <p className="muted">Loading…</p>;
  return (
    <div className="page-body">
      {tabs}
      {err && <p className="form-error" role="alert">Not up to date: {err}</p>}
      {msg && <div className={"toast-q" + (msg.ok ? "" : " bad")} role={msg.ok ? "status" : "alert"} onClick={() => setMsg(null)}>{msg.text}</div>}
      <RoomBoard data={data} onCleared={() => { load(); onPrintersChanged(); }}
        staff={can.fleet ? (r) => {
          const p = printers.find((x) => x.id === r.id);
          return p && <StaffControls room={r} printer={p} lane={lanes?.find((l) => l.id === r.id)} act={act} onOpenJob={onOpenJob}
            onUnpin={(c) => move(c, "pool", lanes?.find((l) => l.id === "pool")?.jobs.length ?? 0)} />;
        } : undefined}
        queue={can.queue && lanes ? <StaffQueue lanes={lanes} drag={drag} setDrag={setDrag} move={move} onOpenJob={onOpenJob} onReset={() => act(() => api.queueReset(), "Back to the automatic order")} /> : undefined}
        drop={can.queue ? { active: !!drag, over: (id) => drag?.fits[id] ?? null, onDrop: (id) => { const c = drag; setDrag(null); if (c) move(c, id, lanes?.find((l) => l.id === id)?.jobs.length ?? 0); } } : undefined} />
      {can.admin && <ScreenLink />}
    </div>
  );
}

/** Admins: the link to open on a screen in the room. It needs no account and can only look. */
function ScreenLink() {
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.screenLink().then((r) => setKey(r.key)).catch((e) => setErr(e.message)); }, []);
  if (key === undefined) return err ? <p className="form-error">{err}</p> : null;
  const url = key ? `${window.location.origin}/#/screen/${key}` : "";
  const make = () => api.newScreenLink().then((r) => { setKey(r.key); setCopied(false); }).catch((e) => setErr(e.message));
  return (
    <section className="job-card staff-card screen-link" aria-label="Screen on the wall">
      <h3>Screen on the wall <span className="staff-tag">Admins only</span></h3>
      <p className="muted">{key ? "Open this link in a full-screen browser in the print room. It needs no sign-in and can only look. Anyone who has the link can see first names and which printer they are using." : "Show this page on a screen in the print room, without signing in there."}</p>
      {key && <input readOnly value={url} aria-label="Screen link" onFocus={(e) => e.target.select()} />}
      <div className="live-controls">
        {key ? <>
          <a className="btn primary" href={url} target="_blank" rel="noreferrer">Open</a>
          <button className="btn" onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true)).catch(() => setErr("Could not copy: select the link and copy it"))}>{copied ? "Copied" : "Copy link"}</button>
          <button className="btn" onClick={() => confirm("Make a new link? The screen using the old one stops working.") && make()}>New link</button>
          <button className="btn" onClick={() => confirm("Switch the wall screen off?") && api.removeScreenLink().then(() => setKey(null)).catch((e) => setErr(e.message))}>Switch off</button>
        </> : <button className="btn primary" onClick={make}>Set up a screen</button>}
      </div>
      {err && <p className="form-error" role="alert">{err}</p>}
    </section>
  );
}
