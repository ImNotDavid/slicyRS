import { useEffect, useState } from "react";
import { api, type Job, type LoadedMaterial } from "../api";
import { colourName } from "../colours";

/** For a job that is still waiting: pick another loaded colour (its spool may have been swapped) without losing its place. */
export default function ColourChange({ job, onChanged }: { job: Job; onChanged: () => void }) {
  const [loaded, setLoaded] = useState<LoadedMaterial[] | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.loadedFilament().then(setLoaded).catch(() => {}); }, [job.waiting_for]);
  if (!loaded) return null;
  const colours = loaded.find((m) => m.material === job.filament)?.colours ?? [];
  const wanted = job.colour && job.colour !== "any" ? job.colour : null;
  const gone = !!wanted && !colours.some((c) => c.colour === wanted.slice(0, 7));
  const pick = async (c: string) => { setErr(""); try { await api.changeColour(job.id, c); setOpen(false); onChanged(); } catch (e) { setErr((e as Error).message); } };
  return (
    <section className={"notice " + (gone ? "warning" : "info")} aria-label="Colour">
      <div className="colour-change">
        <span>{gone ? `${colourName(wanted!)} ${job.filament} is no longer loaded in any printer, so this is stuck. ${colours.length ? "Pick another colour, or ask an operator to load it." : "Ask an operator to load it."}`
          : `Colour: ${wanted ? colourName(wanted) : "any"}`}</span>
        {!gone && !open && <button className="mini" onClick={() => setOpen(true)}>Change colour</button>}
        {(gone || open) && colours.length > 0 && (
          <div className="chips colour-chips" role="group" aria-label="Loaded now">
            {colours.filter((c) => c.colour !== wanted).map((c) => <button key={c.colour} className="chip" onClick={() => pick(c.colour)}><i className="dot-swatch" style={{ background: c.colour }} aria-hidden="true" />{colourName(c.colour)}</button>)}
            {wanted && <button className="chip" onClick={() => pick("any")}>Any colour</button>}
          </div>
        )}
        {err && <p className="form-error" role="alert">{err}</p>}
      </div>
    </section>
  );
}
