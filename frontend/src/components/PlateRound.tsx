import { useState } from "react";
import { api, type Printer } from "../api";

const BUSY = ["RUNNING", "PAUSE", "PREPARE", "SLICING", "OFFLINE"];

/** One round of the room: tick each printer whose plate you have seen empty, then confirm them together (after a restart, or a busy evening).
 *  A printer that needs attention is left out: it gets its own look on its card. */
export default function PlateRound({ printers, onChanged }: { printers: Printer[]; onChanged: () => void }) {
  const due = printers.filter((p) => p.bed && p.bed.state !== "clear" && !BUSY.includes(p.status.state) && !p.attention && !p.maintenance);
  const [ticked, setTicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (due.length < 2) return null;
  const seen = due.filter((p) => ticked.includes(p.id));
  const confirm = async () => {
    setBusy(true); setErr("");
    const failed: string[] = [];
    for (const p of seen) await api.bedClear(p.id, { bed_empty: true, plate_matches: true, filament_matches: true }).catch((e) => failed.push(`${p.name}: ${(e as Error).message}`));
    setErr(failed.join(" ")); setTicked([]); setBusy(false); onChanged();
  };
  return (
    <section className="notice warning plate-round" aria-label="Plates to check">
      <div>
        <b>{due.length} plates to check</b>
        <p className="muted">Nothing starts on these printers until someone has looked. Tick each one you have seen with an empty plate, the right plate type and the filament it shows.</p>
        <div className="chips">
          {due.map((p) => (
            <label key={p.id} className={"chip" + (ticked.includes(p.id) ? " on" : "")}><input type="checkbox" checked={ticked.includes(p.id)}
              onChange={(e) => setTicked(e.target.checked ? [...ticked, p.id] : ticked.filter((x) => x !== p.id))} /> {p.name}</label>
          ))}
          <button className="mini" onClick={() => setTicked(seen.length === due.length ? [] : due.map((p) => p.id))}>{seen.length === due.length ? "Untick all" : "Tick all"}</button>
        </div>
        {err && <p className="form-error" role="alert">{err}</p>}
        <button className="btn primary" disabled={!seen.length || busy} onClick={confirm}>{busy ? "Confirming…" : `Confirm ${seen.length || ""} clear`}</button>
      </div>
    </section>
  );
}
