import { useState } from "react";
import { api } from "../api";

/** One press says the plate is empty, and the next print can start. `seenAt` is the plate this page is showing: if another print has
 *  used the printer since, the server asks the person to look again. */
export default function PlateButton({ printerId, seenAt, label = "Plate is empty", ready, primary = true, onDone }: {
  printerId: string; seenAt?: number | null; label?: string; ready?: boolean; primary?: boolean; onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const press = async () => {
    setBusy(true); setErr("");
    try { await api.bedClear(printerId, { seen_at: seenAt ?? null, ready }); } catch (e) { setErr((e as Error).message); }
    setBusy(false); onDone();
  };
  return <>
    <button className={"btn" + (primary ? " primary" : "")} disabled={busy} onClick={press}>{busy ? "One moment…" : label}</button>
    {err && <p className="form-error" role="alert">{err}</p>}
  </>;
}
