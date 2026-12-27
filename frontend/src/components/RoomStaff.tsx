import { useState, type DragEvent } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ArrowDown, ArrowUp, Camera, MoreHorizontal, Wrench, X } from "lucide-react";
import { api, type Printer, type QueueCard, type QueueLane, type RoomPrinter } from "../api";
import { fmtTime } from "../format";
import CameraView from "./CameraView";

const when = (t: number) => new Date(t * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
export type Act = (fn: () => Promise<unknown>, ok?: string) => void;

/** What staff can do at a printer, under the part of its card that everyone sees. */
export function StaffControls({ room, printer, lane, act, onOpenJob, onUnpin }: {
  room: RoomPrinter; printer: Printer; lane?: QueueLane; act: Act; onOpenJob: (id: string) => void; onUnpin: (c: QueueCard) => void;
}) {
  const [note, setNote] = useState<string | null>(null);         // the maintenance note being written
  const [cam, setCam] = useState(false);
  const busy = ["printing", "paused"].includes(room.show);
  const job = printer.users?.[0]?.job_id;
  const st = printer.status;
  const plateDue = printer.bed && printer.bed.state !== "clear" && st.state !== "OFFLINE";
  const blocked = (lane?.coming ?? []).filter((c) => c.start_blocked);
  return (
    <div className="rp-staff">
      {(printer.users ?? []).map((u) => <button key={u.job_id} className="job-link small" onClick={() => onOpenJob(u.job_id)}>{u.name}: {u.job_name}</button>)}
      {busy && <span className="small-text">{[st.layer_num != null && st.total_layer_num ? `layer ${st.layer_num} of ${st.total_layer_num}` : "", st.nozzle_c != null ? `nozzle ${Math.round(st.nozzle_c)}°` : "", st.bed_c != null ? `bed ${Math.round(st.bed_c)}°` : ""].filter(Boolean).join(" · ")}</span>}
      {printer.attention && <span className="small-text">{printer.attention.reason}</span>}
      {blocked.map((c) => <span key={c.id} className="small-text"><b>{c.name} cannot start:</b> {c.start_blocked}</span>)}
      {(lane?.jobs ?? []).map((c) => <span key={c.id} className="rp-lined">Then <button className="job-link small" onClick={() => onOpenJob(c.id)}>{c.name}</button>
        <button className="icon" aria-label={`Put ${c.name} back in the queue`} title="Back in the queue" onClick={() => onUnpin(c)}><X size={13} /></button></span>)}
      {note !== null && (
        <form className="upkeep-form" onSubmit={(e) => { e.preventDefault(); act(() => api.setMaintenance(printer.id, true, note), `${printer.name} is in maintenance`); setNote(null); }}>
          <input autoFocus value={note} maxLength={200} placeholder="Note everyone sees (new nozzle, back Friday)" aria-label="Maintenance note" onChange={(e) => setNote(e.target.value)} />
          <button className="btn primary">Start maintenance</button><button type="button" className="btn" onClick={() => setNote(null)}>Cancel</button>
        </form>
      )}
      {cam && <CameraView printerId={printer.id} />}
      <div className="rp-actions">
        {busy && job && (room.show === "paused" ? <button className="btn primary" onClick={() => act(() => api.controlPrint(job, "resume"))}>Resume</button>
          : <button className="btn" onClick={() => act(() => api.controlPrint(job, "pause"))}>Pause</button>)}
        {busy && job && <button className="btn danger" onClick={() => confirm(`Stop the print on ${printer.name}? It cannot be resumed.`) && act(() => api.controlPrint(job, "stop"))}>Stop</button>}
        {printer.attention && !busy && <button className="btn primary" onClick={() => act(() => (plateDue ? api.bedClear(printer.id, { seen_at: printer.bed!.at, ready: true }) : api.markReady(printer.id)), `${printer.name} is back in service`)}>
          {plateDue ? "Plate empty, back in service" : "Back in service"}</button>}
        {printer.maintenance && <button className="btn primary" onClick={() => act(() => api.setMaintenance(printer.id, false), `${printer.name} is back in service`)}>Back in service</button>}
        <Menu.Root>
          <Menu.Trigger className="mini rp-more" aria-label={`More for ${printer.name}`}><MoreHorizontal size={16} /></Menu.Trigger>
          <Menu.Portal><Menu.Content className="acct-menu" align="end" sideOffset={4}>
            {!printer.maintenance && <Menu.Item className="menu-item" onSelect={() => setNote("")}><Wrench size={16} /> Maintenance…</Menu.Item>}
            {!busy && printer.bed?.state === "clear" && <Menu.Item className="menu-item" onSelect={() => act(() => api.bedOccupied(printer.id), `${printer.name}: nothing starts until its plate is empty`)}><X size={16} /> The plate is not empty</Menu.Item>}
            {printer.camera && <Menu.Item className="menu-item" onSelect={() => setCam(!cam)}><Camera size={16} /> {cam ? "Hide camera" : "Camera"}</Menu.Item>}
          </Menu.Content></Menu.Portal>
        </Menu.Root>
      </div>
    </div>
  );
}

/** The queue as staff see it: drag a print to reorder it, or onto a printer; the arrows and the menu do the same without dragging. */
export function StaffQueue({ lanes, drag, setDrag, move, onReset, onOpenJob }: {
  lanes: QueueLane[]; drag: QueueCard | null; setDrag: (c: QueueCard | null) => void; move: (c: QueueCard, lane: string, index: number) => void; onReset: () => void; onOpenJob: (id: string) => void;
}) {
  const jobs = lanes.find((l) => l.id === "pool")?.jobs ?? [];
  const printers = lanes.filter((l) => l.id !== "pool");
  const arranged = lanes.some((l) => l.jobs.some((c) => c.hand_placed || l.id !== "pool"));
  const drop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    if (!drag) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("li[data-id]")].filter((el) => el.dataset.id !== drag.id);
    move(drag, "pool", rows.filter((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 < e.clientY; }).length);
    setDrag(null);
  };
  return (
    <section className={"room-next staff" + (drag ? " dragging" : "")} aria-label="Queue" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <h2>Next up <span>{jobs.length}</span></h2>
      {jobs.length ? <p>Drag to reorder, or onto a printer.</p> : <p>Nothing waiting.</p>}
      <ol>{jobs.map((c, i) => (
        <li key={c.id} data-id={c.id} draggable className={drag?.id === c.id ? "drag" : ""} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.id); setDrag(c); }} onDragEnd={() => setDrag(null)}>
          <button className="job-link" onClick={() => onOpenJob(c.id)}>{c.name}</button><span className="mono">{fmtTime(c.estimate_s)}</span>
          <span className="who">{c.owner} · {c.filament}{c.pickup_by ? ` · pickup ${when(c.pickup_by)}` : ""}{c.at_risk ? " (at risk)" : ""}</span>
          {c.waiting_for && <span className="why-wait">{c.waiting_for}</span>}
          <span className="q-act">
            <button className="mini" aria-label={`Move ${c.name} up`} disabled={i === 0} onClick={() => move(c, "pool", i - 1)}><ArrowUp size={14} /></button>
            <button className="mini" aria-label={`Move ${c.name} down`} disabled={i === jobs.length - 1} onClick={() => move(c, "pool", i + 1)}><ArrowDown size={14} /></button>
            <select aria-label={`Send ${c.name} to a printer`} value="" onChange={(e) => { if (e.target.value) move(c, e.target.value, 0); }}>
              <option value="">Send to…</option>{printers.filter((p) => !c.fits[p.id]).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </span>
        </li>))}</ol>
      {arranged && <button className="mini" onClick={() => confirm("Put every print back in the automatic order?") && onReset()}>Back to the automatic order</button>}
    </section>
  );
}
