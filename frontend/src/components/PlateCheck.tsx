import { useState } from "react";
import { api, CAUSE_LABELS } from "../api";

const STAFF_ITEMS = [["bed_empty", "The build plate is empty"], ["plate_matches", "The plate type matches the printer's setting"],
  ["filament_matches", "The loaded filament is what the printer shows"]] as const;
const OWNER_ITEMS = [["bed_empty", "I have taken my part off, and the empty plate is back on the printer"]] as const;

/** Before a plate counts as clear: staff go through three points, an owner only says their own part is gone. */
export default function PlateCheck({ printerId, onDone, askCause, staff, attention }: { printerId: string; onDone: () => void; askCause?: boolean; staff: boolean; attention?: boolean }) {
  const items = staff ? STAFF_ITEMS : OWNER_ITEMS;
  const [ticks, setTicks] = useState({ bed_empty: false, plate_matches: false, filament_matches: false });
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState("");
  const [cause, setCause] = useState("");
  const confirm = async () => {
    setErr("");
    try { await api.bedClear(printerId, { ...ticks, ready, cause: cause || null }); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="bed-check">
      {items.map(([k, label]) => (
        <label className="check" key={k}><input type="checkbox" checked={ticks[k]} onChange={(e) => setTicks({ ...ticks, [k]: e.target.checked })} /> {label}</label>
      ))}
      {askCause && (                          /* 2.13: the print on this plate failed and nobody has said why yet */
        <label className="field-row">The print failed. Why, if you can tell? (optional)
          <select value={cause} onChange={(e) => setCause(e.target.value)}><option value="">Not sure / skip</option>
            {Object.entries(CAUSE_LABELS).filter(([k]) => k !== "on_purpose").map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      )}
      {staff && attention && <label className="check"><input type="checkbox" checked={ready} onChange={(e) => setReady(e.target.checked)} /> I have looked at the printer and it is fine: put it back in service</label>}
      {err && <p className="form-error" role="alert">{err}</p>}
      <button className="btn primary" disabled={!items.every(([k]) => ticks[k])} onClick={confirm}>{staff ? "Confirm clear" : "Done, the plate is empty"}</button>
    </div>
  );
}
