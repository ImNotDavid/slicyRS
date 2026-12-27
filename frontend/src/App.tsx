import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDownToLine, Copy, Download, Layers, Maximize, Move3d, Pause, Play, Printer as PrinterIcon, RotateCcw, RotateCw, Scaling, Sparkles, X } from "lucide-react";
import { api, gcodeUrl, modelUrl, type AssignResult, type Catalog, type Job, type JobPage, type LoadedMaterial, type Printer, type Transform, type User } from "./api";
import { colourName } from "./colours";
import { IDENTITY, MAX_PARTS, newPart, payload, plateSpec, type Part } from "./plate";
import PartsPanel from "./components/PartsPanel";
import Viewport from "./components/Viewport";
import { TRAVEL, type FeatureInfo } from "./gcode";
import SettingsPanel from "./components/SettingsPanel";
import SavedPresets from "./components/SavedPresets";
import { fmtTime } from "./format";
import { quarterTurn } from "./turn";
import { loadDraft, saveDraft } from "./draft";
import { poll } from "./poll";
import SubmitModal from "./components/SubmitModal";
import TermsDialog from "./components/TermsDialog";

type Value = number | string | boolean;
const SUPPORT_KEYS = ["enable_support", "support_type", "support_on_build_plate_only", "support_threshold_angle", "support_critical_regions_only"];   // kept when the goal changes
const SUPPORT_AT = 15;                         // percent of the surface overhanging from which the guided view switches supports on
const PLAY_SECONDS = 12;                       // a full run through the visible layers in the G-code playback
// 2.5: rough wait before a printer could start this, for the printer menu
const waitText = (s?: number | null) => (s == null ? "" : s < 300 ? " · free now" : ` · about ${s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")}` : Math.round(s / 60) + " min"} wait`);
const hex = (n: number) => "#" + n.toString(16).padStart(6, "0");

export default function App({ user, active, onSubmitted, reuseRequest, onReused, partRequest, onPartLoaded }: {
  user: User; active: boolean; onSubmitted: (jobId: string) => void; reuseRequest: JobPage | null; onReused: () => void;
  partRequest: { id: string; add: boolean } | null; onPartLoaded: () => void;
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [overlapPairs, setOverlapPairs] = useState<[string, string][]>([]);
  const [filament, setFilament] = useState("PLA");
  // owner request: only the materials and colours loaded in the pool's printers right now are offered
  const [loaded, setLoaded] = useState<LoadedMaterial[] | null>(null);
  const [colour, setColour] = useState<string | null>(null);
  useEffect(() => {
    if (active) return poll(() => { api.loadedFilament().then(setLoaded).catch(() => {}); }, 30000);
  }, [active]);
  const colours = loaded?.find((m) => m.material === filament)?.colours ?? [];
  useEffect(() => {
    if (!loaded) return;
    if (loaded.length && !loaded.some((m) => m.material === filament)) { setFilament(loaded[0].material); return; }
    if (!(colour === "any" && colours.length) && !colours.some((c) => c.colour === colour)) setColour(colours[0]?.colour ?? null);
  }, [loaded, filament]); // eslint-disable-line react-hooks/exhaustive-deps
  const noFilament = loaded !== null && !colour;
  const colourPicker = (
    <div className="chips colour-chips" role="radiogroup" aria-label="Colour">
      {colours.map((c) => (
        <button key={c.colour} role="radio" aria-checked={colour === c.colour} className={"chip" + (colour === c.colour ? " on" : "")}
          title={`Loaded on ${c.printers.join(", ")}`} onClick={() => setColour(c.colour)}>
          <i className="dot-swatch" style={{ background: c.colour }} aria-hidden="true" />{colourName(c.colour)}</button>
      ))}
      {colours.length > 1 && <button role="radio" aria-checked={colour === "any"} className={"chip" + (colour === "any" ? " on" : "")} title="Whatever is loaded: usually the quickest"
        onClick={() => setColour("any")}>Any colour</button>}
    </div>
  );
  const noFilamentNote = <p className="form-error">No filament is loaded in a printer you can use right now (or the printers are offline). Ask an operator to load some, then try again.</p>;
  const [preset, setPreset] = useState("0.20mm Standard");
  const [settings, setSettings] = useState<Record<string, Value>>({});
  // the tools act on the selected part; the rest of the app reads it as "the model" and "its transform"
  const selectedPart = parts.find((p) => p.uid === selectedUid) ?? parts[0] ?? null;
  const model = selectedPart?.model ?? null;
  const transform = selectedPart?.transform ?? IDENTITY;
  const setTransform = (t: Transform | ((t: Transform) => Transform)) =>
    setParts((ps) => ps.map((p) => (p.uid === selectedPart?.uid ? { ...p, transform: typeof t === "function" ? t(p.transform) : t } : p)));
  const viewParts = useMemo(() => parts.map((p) => ({ uid: p.uid, url: modelUrl(p.model.id), transform: p.transform })), [parts]);
  const plateName = parts.length > 1 ? `${parts[0].model.name} + ${parts.length - 1} more` : parts[0]?.model.name ?? "No file";
  const [tool, setTool] = useState<"move" | "rotate" | "scale" | null>(null);
  const [pickFace, setPickFace] = useState(false);
  const [showOverhang, setShowOverhang] = useState(false);
  // the share of each part's surface that needs support as it is turned now (an estimate); null while it is being worked out
  const [overhangs, setOverhangs] = useState<Record<string, number>>({});
  const onOverhang = useCallback((pct: number | null) => { if (pct != null) setOverhangs((o) => ({ ...o, [selectedRef.current]: pct })); }, []);
  const selectedRef = useRef("");
  selectedRef.current = selectedPart?.uid ?? "";
  const overhangPercent = selectedPart ? overhangs[selectedPart.uid] ?? null : null;
  const worstOverhang = Math.max(0, ...parts.map((p) => overhangs[p.uid] ?? 0));
  const supportTouched = useRef(false);                  // once the person decides about supports, the guided view leaves them alone
  const [autoSupport, setAutoSupport] = useState(false);
  const [features, setFeatures] = useState<FeatureInfo[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [travel, setTravel] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [goal, setGoal] = useState<string | null>("standard");
  const [goalNotes, setGoalNotes] = useState<string[]>([]);
  const [assignment, setAssignment] = useState<AssignResult | null>(null);
  const [manualPrinter, setManualPrinter] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [gcode, setGcode] = useState<string | null>(null);
  const [mode, setMode] = useState<"prepare" | "preview">("prepare");
  const [layerCount, setLayerCount] = useState(0);
  const [layerRange, setLayerRange] = useState<[number, number]>([0, 0]);
  const [fitSignal, setFitSignal] = useState(0);
  const [modal, setModal] = useState<null | "submit" | "terms">(null);
  const isAdmin = user.role === "admin";
  const [workflow, setWorkflowState] = useState<"guided" | "full">(() => { try { return localStorage.getItem("workflow") === "full" ? "full" : "guided"; } catch { return "guided"; } });
  const simple = workflow === "guided";                  // one screen with the choices that matter; "full" is the advanced view
  const setWorkflow = (w: "guided" | "full") => { setWorkflowState(w); setTool(null); setPickFace(false); setShowOverhang(false); if (w === "guided") setManualPrinter(""); try { localStorage.setItem("workflow", w); } catch { /* not remembered */ } };
  const criticalTouched = useRef(false);                 // once the person sets it themselves, the guided default stops applying
  const [uploading, setBusy] = useState(false);
  const [slicing, setSlicing] = useState(false);
  const busy = uploading || slicing;
  const [message, setMessage] = useState<{ kind: "error" | "ok"; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const addInput = useRef<HTMLInputElement>(null);

  const refreshPrinters = useCallback(() => api.printers().then(setPrinters).catch(() => {}), []);

  useEffect(() => {
    api.catalog().then((c) => { setCatalog(c); setSettings(c.preset_defaults["0.20mm Standard"]); }).catch((e) => setMessage({ kind: "error", text: e.message }));
  }, []);
  useEffect(() => { if (active) return poll(refreshPrinters, 5000); }, [active, refreshPrinters]);

  // the guided view starts with "support critical regions only" on: fewer supports, less to clean up
  useEffect(() => {
    if (workflow === "guided" && catalog && !criticalTouched.current) setSettings((s) => (s.support_critical_regions_only ? s : { ...s, support_critical_regions_only: true }));
  }, [workflow, catalog, preset]);   // eslint-disable-line react-hooks/exhaustive-deps

  // guided view: a part that clearly needs supports gets them, and says so; the person can still switch them off
  useEffect(() => {
    if (workflow !== "guided" || supportTouched.current || !catalog) return;
    const need = worstOverhang >= SUPPORT_AT;
    if (need && !settings.enable_support) { setSettings((s) => ({ ...s, enable_support: true })); setAutoSupport(true); }
    if (!need && autoSupport) { setSettings((s) => ({ ...s, enable_support: false })); setAutoSupport(false); }
  }, [workflow, worstOverhang, settings.enable_support, autoSupport, catalog]);

  const changePreset = (id: string) => {
    setGoal(null);
    setPreset(id);
    if (catalog) setSettings(catalog.preset_defaults[id]);
  };

  // the nozzle size is implied by the process preset; the choices are the nozzles the fleet has
  const nozzle = catalog?.process_presets.find((p) => p.id === preset)?.nozzle ?? 0.4;
  const fleetNozzles = useMemo(() => {
    const sizes = [...new Set(printers.filter((p) => p.enabled && p.nozzle_mm).map((p) => p.nozzle_mm as number))].sort((a, b) => a - b);
    return sizes.length ? sizes : [0.4];
  }, [printers]);
  const changeNozzle = (n: number) => {
    if (!catalog) return;
    if (goal) applyGoal(goal, filament, n);
    else changePreset(catalog.goals.find((g) => g.id === "standard")?.presets[String(n)] ?? preset);
  };
  useEffect(() => { // the chosen nozzle must be one a printer actually has
    if (catalog && printers.length && !fleetNozzles.includes(nozzle)) changeNozzle(fleetNozzles[0]);
  }, [fleetNozzles, catalog, nozzle]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyGoal = async (id: string, material = filament, n = nozzle) => {
    try {
      const r = await api.goal(id, material, n);
      setPreset(r.preset); setSettings((prev) => ({ ...r.settings, ...Object.fromEntries(SUPPORT_KEYS.filter((k) => k in prev).map((k) => [k, prev[k]])) })); setGoal(id); setGoalNotes(r.notes);
    } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); }
  };
  // a goal follows the material: switching filament re-applies it with that material's adjustments
  const keepSettingsOnce = useRef(false);   // "same settings again" sets material and settings together: do not re-apply the goal over them
  useEffect(() => { if (keepSettingsOnce.current) { keepSettingsOnce.current = false; return; } if (goal && catalog) applyGoal(goal, filament); }, [filament]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-run printer assignment whenever the part, material, transform or fleet changes.
  const fleetKey = JSON.stringify(printers.map((p) => [p.id, p.status.state, p.queue_depth, p.bed?.state, p.status.ams]));
  useEffect(() => {
    if (!parts.length) { setAssignment(null); return; }
    const t = setTimeout(() => {
      api.assign(plateSpec(parts), filament, nozzle, colour).then(setAssignment).catch((e) => setMessage({ kind: "error", text: e.message }));
    }, 200);
    return () => clearTimeout(t);
  }, [parts, filament, colour, fleetKey, nozzle]);

  // Any input change invalidates the previous slice.
  const sliceRun = useRef(0);
  const [sliceError, setSliceError] = useState("");
  useEffect(() => { sliceRun.current++; setSlicing(false); setSliceError(""); setJob(null); setGcode(null); setMode("prepare"); }, [parts, filament, simple ? null : colour, preset, settings, manualPrinter]);   // the colour does not change the toolpaths, only (in the advanced view) the printer

  const chosenId = manualPrinter || assignment?.chosen || "";
  const chosen = assignment?.candidates.find((c) => c.printer_id === chosenId);
  const chosenPrinter = printers.find((p) => p.id === chosenId);
  const bed = useMemo<[number, number, number]>(
    () => (chosenPrinter && catalog ? catalog.printer_models[chosenPrinter.model].bed : [256, 256, 256]),
    [chosenPrinter, catalog]);

  const upload = async (file: File) => {                       // opening a file starts a new plate with that one part
    setBusy(true); setMessage(null);
    try {
      const p = newPart(await api.upload(file));
      supportTouched.current = false;
      setParts([p]); setSelectedUid(p.uid); setManualPrinter("");
    } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); }
    setBusy(false);
  };

  // the printer model the slicer lays the plate out for: the chosen printer, else the smallest bed in the fleet (so the layout fits all of them)
  const layoutPrinterModel = (): string => {
    if (chosenPrinter) return chosenPrinter.model;
    const beds = printers.filter((p) => p.enabled && catalog?.printer_models[p.model]).map((p) => ({ m: p.model, a: catalog!.printer_models[p.model].bed }));
    beds.sort((x, y) => x.a[0] * x.a[1] - y.a[0] * y.a[1]);
    return beds[0]?.m ?? "X1C";
  };
  const arrangeAll = async (list: Part[]) => {
    if (list.length < 2) { setParts(list); return; }
    setBusy(true);
    try {
      const r = await api.arrange(list.map(payload), layoutPrinterModel(), filament, preset);
      setParts(list.map((p, i) => ({ ...p, transform: { ...p.transform, position: r.parts[i].position,
        rotation: [p.transform.rotation[0], p.transform.rotation[1], (((p.transform.rotation[2] + r.parts[i].rotation_z) % 360) + 360) % 360] as [number, number, number] } })));
    } catch (e) {
      setParts(list);
      setMessage({ kind: "error", text: (e as Error).message });
    }
    setBusy(false);
  };
  const addPart = async (file: File) => {
    if (parts.length >= MAX_PARTS) { setMessage({ kind: "error", text: `A plate holds at most ${MAX_PARTS} parts` }); return; }
    setBusy(true); setMessage(null);
    try {
      const p = newPart(await api.upload(file));
      setBusy(false);
      setSelectedUid(p.uid);
      await arrangeAll([...parts, p]);
    } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); setBusy(false); }
  };
  const addCopies = async (uid: string, count: number) => {
    const src = parts.find((p) => p.uid === uid);
    if (!src) return;
    const copies = Array.from({ length: Math.min(count, MAX_PARTS - parts.length) }, () => newPart(src.model, { ...src.transform }));
    await arrangeAll([...parts, ...copies]);
  };
  const removePart = (uid: string) => {
    const rest = parts.filter((p) => p.uid !== uid);
    setParts(rest);
    if (selectedUid === uid) setSelectedUid(rest[0]?.uid ?? null);
  };



  // My Parts: open a saved part on a new plate, or add it to the plate already here (2.17)
  useEffect(() => {
    if (!partRequest || !catalog) return;
    (async () => {
      try {
        const m = await api.modelInfo(partRequest.id);
        const p = newPart(m);
        setJob(null); setGcode(null); setMode("prepare");
        if (partRequest.add && parts.length) {
          if (parts.length >= MAX_PARTS) setMessage({ kind: "error", text: `A plate holds at most ${MAX_PARTS} parts` });
          else { setSelectedUid(p.uid); await arrangeAll([...parts, p]); }
        } else { supportTouched.current = false; setParts([p]); setSelectedUid(p.uid); setManualPrinter(""); }
        setMessage({ kind: "ok", text: `${m.name} ${partRequest.add && parts.length ? "added to the plate" : "opened"}` });
      } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); }
      onPartLoaded();
    })();
  }, [partRequest, catalog]);   // eslint-disable-line react-hooks/exhaustive-deps

  // "Same settings again" from a job page: the same material, preset, goal and settings, and the same parts if their files still exist
  useEffect(() => {
    if (!reuseRequest || !catalog) return;
    const r = reuseRequest;
    (async () => {
      if (r.filament !== filament) keepSettingsOnce.current = true;
      criticalTouched.current = true; supportTouched.current = true;      // the job's own support choices win over the guided default
      setFilament(r.filament); setPreset(r.preset); setGoal(r.goal?.id ?? null);
      setSettings({ ...catalog.preset_defaults[r.preset], ...r.settings });
      setJob(null); setGcode(null); setMode("prepare");
      const usable = r.parts.filter((x) => x.available && x.model_id);
      try {
        const infos = await Promise.all(usable.map((x) => api.modelInfo(x.model_id!)));
        const next = infos.map((m, i) => newPart(m, { rotation: usable[i].rotation ?? [0, 0, 0], scale: usable[i].scale ?? 1, position: usable[i].position ?? [0, 0] }));
        setParts(next); setSelectedUid(next[0]?.uid ?? null);
      } catch { setParts([]); }
      const missing = r.parts.length - usable.length;
      setMessage(missing ? { kind: "error", text: `${missing === r.parts.length ? "The file was" : `${missing} of the files were`} removed after not being used for a while. Upload ${missing === 1 ? "it" : "them"} again; the settings are kept.` }
        : { kind: "ok", text: `${r.job.name}: same settings loaded` });
      onReused();
    })();
  }, [reuseRequest, catalog]);   // eslint-disable-line react-hooks/exhaustive-deps   // eslint-disable-line react-hooks/exhaustive-deps

  // one press: accept the rules if that is still to do, estimate (the slice just seen is reused), and join the pool
  const [adding, setAdding] = useState(false);
  const [groupId, setGroupId] = useState(user.main_group ?? user.groups?.[0]?.id ?? "");
  const sent = (j: Job) => {               // a clean plate afterwards, so it cannot be sent twice by mistake
    setModal(null); lastSlice.current = undefined; setParts([]); setSelectedUid(null); setOverhangs({});
    saveDraft(user.id, { parts: [], filament, colour, preset, goal, settings });
    onSubmitted(j.id);
  };
  const addToPool = async (accepted = false) => {
    if (user.terms_needed && !accepted) { setModal("terms"); return; }
    setModal(null); setAdding(true); setBusy(true); setMessage(null);
    let id = "";
    try {
      let j = await api.draft({ ...plateSpec(parts), filament, preset, settings, goal });
      id = j.id;
      while (j.phase === "submitted" || j.phase === "previewing") { await new Promise((r) => setTimeout(r, 500)); j = await api.job(id); }
      if (j.phase === "failed") throw new Error(j.error ?? "The part could not be sliced");
      sent(await api.submit(id, { colour: colour ?? undefined, group_id: groupId || undefined }));
    } catch (e) {
      if (id) api.discard(id).catch(() => undefined);
      setMessage({ kind: "error", text: (e as Error).message });
    }
    setAdding(false); setBusy(false);
  };
  // when it would be ready if it were added now
  const [eta, setEta] = useState("");
  const sliceId = job?.state === "done" ? job.id : null;
  useEffect(() => {
    setEta("");
    if (!sliceId) return;
    let live = true;
    api.forecast(sliceId, { colour, group_id: groupId }).then((f) => { if (live) setEta(!f.feasible || !f.earliest_finish || f.in_service === false ? "not known yet"
      : `about ${new Date(f.earliest_finish * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}${f.plate_check ? ", once a plate is emptied" : ""}`); }).catch(() => {});
    return () => { live = false; };
  }, [sliceId, groupId, colour]);   // eslint-disable-line react-hooks/exhaustive-deps

  const lastSlice = useRef<string | undefined>(undefined);
  const slice = async () => {
    if (!model) return;
    const run = ++sliceRun.current;                       // a change to the plate while slicing makes this run out of date
    const current = () => run === sliceRun.current;
    setSlicing(true); setMessage(null); setSliceError("");
    try {
      let j = await api.slice({ ...plateSpec(parts), filament, colour, preset, settings, goal, printer_id: manualPrinter || undefined, replaces: lastSlice.current });
      lastSlice.current = j.id;
      while (j.state === "slicing" && current()) {
        setJob(j);
        await new Promise((r) => setTimeout(r, 800));
        j = await api.job(j.id);
      }
      if (!current()) return;
      if (j.state === "failed") throw new Error(j.error ?? "Slicing failed");
      const text = await fetch(gcodeUrl(j.id)).then((r) => r.text());
      if (!current()) return;
      setJob(j); setGcode(text); setMode("preview");
    } catch (e) { if (current()) { setSliceError((e as Error).message); setMessage({ kind: "error", text: (e as Error).message }); } }
    if (current()) setSlicing(false);
  };

  const orientTo = async (mode: "flat" | "auto" | "face", normal?: [number, number, number]) => {
    if (!model) return;
    setBusy(true);
    try {
      const r = await api.orient(model.id, mode, normal);
      setTransform({ ...transform, rotation: r.rotation });
      setMessage({ kind: "ok", text: mode === "face" ? "Laid on the face you picked" : mode === "flat" ? "Laid flat on its largest face" : r.before.overhang_percent - r.after.overhang_percent > 0.5
        ? `Turned to need less support (overhang ${Math.round(r.before.overhang_percent)}% → ${Math.round(r.after.overhang_percent)}%)` : "Already a good orientation" });
    } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); }
    setBusy(false);
  };

  const [lapse, setLapse] = useState(false);   // 2.8: record a timelapse of a print started from here
  const print = async () => {
    if (!job) return;
    setBusy(true);
    try {
      const r = await api.print(job.id, lapse);
      setJob({ ...job, printed: true, queued: true }); lastSlice.current = undefined;
      setMessage({ kind: "ok", text: r.started ? `Printing on ${job.printer_name}` : `Uploaded '${r.file}' to ${job.printer_name}'s SD card but it has not reported starting. Start it from the printer's screen.` });
      refreshPrinters();
    } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); }
    setBusy(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setModal(null); setTool(null); setPickFace(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (message?.kind !== "ok") return;
    const t = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(t);
  }, [message]);

  useEffect(() => { if (mode !== "prepare" || tool) setPickFace(false); }, [mode, tool]);

  // a new G-code starts with everything shown and no playback
  useEffect(() => { setHidden([]); setTravel(false); setProgress(null); setPlaying(false); }, [gcode]);
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setProgress((p) => {
        const next = (p ?? 0) + dt / PLAY_SECONDS;
        if (next >= 1) { setPlaying(false); return 1; }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {                        // the simple view keeps the preview up to date by itself
    if (!simple || !active || job || busy || sliceError || overlapPairs.length || !assignment?.chosen) return;
    const t = setTimeout(slice, 700);      // lets a change to the plate settle first
    return () => clearTimeout(t);
  }, [simple, active, job, busy, sliceError, overlapPairs.length, assignment?.chosen, parts, filament, preset, settings]);   // eslint-disable-line react-hooks/exhaustive-deps

  // keep the plate in this browser, so a refresh or a new sign-in does not lose it
  const restored = useRef(false);
  useEffect(() => {
    if (!catalog || restored.current) return;
    const d = reuseRequest || partRequest ? null : loadDraft(user.id);
    if (!d || !catalog.preset_defaults[d.preset]) { restored.current = true; return; }
    Promise.all(d.parts.map((p) => api.modelInfo(p.model.id).then(() => p).catch(() => null))).then((found) => {
      restored.current = true;
      const still = found.filter((p): p is Part => !!p);
      if (!still.length) return;
      if (d.filament !== filament) keepSettingsOnce.current = true;
      criticalTouched.current = true; supportTouched.current = true;
      setFilament(d.filament); setColour(d.colour); setPreset(d.preset); setGoal(d.goal); setSettings(d.settings);
      setParts(still); setSelectedUid(still[0].uid);
    });
  }, [catalog]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!restored.current) return;
    const t = setTimeout(() => saveDraft(user.id, { parts, filament, colour, preset, goal, settings }), 400);
    return () => clearTimeout(t);
  }, [parts, filament, colour, preset, goal, settings, user.id]);

  const onLayerCount = useCallback((n: number) => { setLayerCount(n); setLayerRange([0, Math.max(0, n - 1)]); }, []);

  if (!catalog) return <div className="loading">{message?.text ?? "Loading…"}</div>;

  const ready = job?.state === "done";

  const modelBlock = (
    <>
        {parts.length > 0 && (
          <PartsPanel parts={parts} selectedUid={selectedPart?.uid ?? null} overlapping={overlapPairs} busy={busy} onSelect={setSelectedUid} onRemove={removePart}
            onAdd={() => addInput.current?.click()} onArrange={() => arrangeAll(parts)} onCopies={addCopies} />
        )}

        {model?.checks?.length ? (
          <div className="card checks" aria-label="Checks on the uploaded model">
            {model.checks.map((c) => <p key={c.text} className={c.level === "warn" ? "form-error" : "muted"}>{c.level === "warn" ? "Check: " : ""}{c.text}</p>)}
          </div>
        ) : null}

        {showOverhang && overhangPercent != null && mode === "prepare" && model && workflow === "full" && (
          <div className="card checks" role="status">
            <p className={overhangPercent >= 15 ? "form-error" : "muted"}>
              {overhangPercent < 0.5 ? "No faces need support at this orientation (estimate)."
                : `About ${Math.round(overhangPercent)}% of the surface will need support at this orientation (estimate, ${Number(settings.support_threshold_angle) || 45}° threshold, shown in red). The sliced preview shows the real supports.`}
            </p>
          </div>
        )}

    </>
  );
  const printerCard = (
    <>
        <div className="card">
          <div className="printer-head">
            <div className="printer-icon"><PrinterIcon size={34} /></div>
            <div>
              <strong>{chosenPrinter ? chosenPrinter.model : model ? "No eligible printer" : "Auto printer"}</strong>
              <div className="muted">{chosenPrinter ? `${chosenPrinter.name} · ${chosenPrinter.bed_type.replace(" Plate", "")}` : "Open a model to assign"}</div>
            </div>
            <div className="plate">{bed[0]}×{bed[1]}</div>
          </div>
          <select className="row-select" aria-label="Printer" value={manualPrinter} onChange={(e) => setManualPrinter(e.target.value)} disabled={!assignment}>
            <option value="">{!model ? "Auto: open a model first" : assignment?.chosen ? "Auto (recommended)" : "Auto: none eligible"}</option>
            {assignment?.candidates.map((c) => (
              <option key={c.printer_id} value={c.printer_id} disabled={!c.eligible}>
                {c.name} ({c.model}){c.eligible ? (c.bed !== "clear" && (c.wait_s ?? 0) < 300 ? " · plate needs checking" : waitText(c.wait_s)) : ` — ${c.blockers[0] ?? "not eligible"}`}
              </option>
            ))}
          </select>
          {chosen && (
            <ul className="why">
              {chosen.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          )}
          {assignment && !assignment.chosen && (
            <ul className="why bad">
              {[...new Set(assignment.candidates.flatMap((c) => c.blockers))].slice(0, 4).map((b) => <li key={b}>{b}</li>)}
            </ul>
          )}
        </div>

    </>
  );
  const filamentCard = (
    <>
        <div className="card">
          <div className="printer-head">
            <div className="spool" style={{ background: (colour === "any" ? null : colour) ?? chosenPrinter?.status.ams?.find((s) => s.slot === chosen?.loaded_slot)?.color ?? "#2f6bff" }} />
            <div>
              <strong>{filament}</strong>
              <div className="muted">{catalog.filaments[filament].nozzle}° / {catalog.filaments[filament].bed}°
                {catalog.filaments[filament].enclosed ? " · needs enclosure" : ""}</div>
            </div>
          </div>
          <select className="row-select" value={filament} onChange={(e) => setFilament(e.target.value)} aria-label="Material (loaded in the pool now)">
            {(loaded ?? []).map((m) => <option key={m.material} value={m.material}>{catalog.filaments[m.material]?.orca ?? m.material}</option>)}
          </select>
          <select className="row-select" value={colour ?? ""} onChange={(e) => setColour(e.target.value)} aria-label="Colour (loaded in the pool now)">
            {colours.length > 1 && <option value="any">Any colour (usually the quickest)</option>}
            {colours.map((c) => <option key={c.colour} value={c.colour}>{colourName(c.colour)} ({c.colour}) · {c.printers.join(", ")}</option>)}
          </select>
          {noFilament && noFilamentNote}
          <select className="row-select" value={nozzle} aria-label="Nozzle size" onChange={(e) => changeNozzle(Number(e.target.value))}
            title="Only nozzle sizes that your printers have are offered">
            {fleetNozzles.map((n) => <option key={n} value={n}>{n} mm nozzle</option>)}
          </select>
        </div>

    </>
  );
  const goalsBlock = (
    <>
        <div className="goals" role="group" aria-label="Print goal">
          {catalog.goals.map((g) => (
            <button key={g.id} className={"goal" + (goal === g.id ? " on" : "")} aria-pressed={goal === g.id} title={g.description}
              onClick={() => applyGoal(g.id)}>{g.name}</button>
          ))}
        </div>
        {goal && (
          <p className="goal-note muted">{catalog.goals.find((g) => g.id === goal)?.description}{goalNotes.length ? " " + goalNotes.join(" ") : ""}</p>
        )}

    </>
  );
  const fullSettings = (
    <>
        <div className="preset-row">
          <select value={preset} onChange={(e) => changePreset(e.target.value)}>
            {catalog.process_presets.filter((p) => p.nozzle === nozzle).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <button className="icon-btn" title="Reset settings to preset" aria-label="Reset settings to preset"
            disabled={JSON.stringify(settings) === JSON.stringify(catalog.preset_defaults[preset])}
            onClick={() => { setGoal(null); setSettings(catalog.preset_defaults[preset]); }}><RotateCcw size={18} /></button>
        </div>

        <SavedPresets catalog={catalog} user={user} current={{ preset, filament, settings }}
          onApply={(p) => { setGoal(null); setFilament(p.filament); setPreset(p.preset); setSettings({ ...catalog.preset_defaults[p.preset], ...p.settings }); }} />

        <SettingsPanel catalog={catalog} values={settings} baseline={catalog.preset_defaults[preset]}
          onChange={(k, v) => { setGoal(null); setSettings((s) => ({ ...s, [k]: v })); }} />
    </>
  );

  const nobody = !!assignment && !assignment.chosen;
  const canAdd = !!model && !busy && !!colour && !overlapPairs.length && (ready || !!sliceError || nobody);
  const groups = user.groups ?? [];
  // the one way to print: into the pool. Operators (and roles that allow it) can open the extra choices.
  const addButton = <button className="btn primary" disabled={!canAdd} onClick={() => addToPool()}>{adding ? "Adding…" : "Add to pool"}</button>;
  const addExtras = <>
    {groups.length > 1 && <label className="field-row">This print is for
      <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>}
    {(user.can?.print_options || groups.some((g) => g.rights.includes("pick_printer"))) && <button className="link" disabled={!canAdd} onClick={() => setModal("submit")}>Add with options…</button>}
  </>;
  const warnings = (model?.checks ?? []).filter((c) => c.level === "warn" && !/overhang/i.test(c.text));     // supports have their own notice
  const facts = ready && (
    <dl className="review-facts">
      <dt>Print time</dt><dd>{fmtTime(job!.stats?.time_s)}</dd>
      <dt>Filament</dt><dd>{colour === "any" ? `${filament}, any colour` : `${colourName(colour ?? "any")} ${filament}`}{job!.stats?.filament_g != null ? ` · ${job!.stats.filament_g} g` : ""}</dd>
      <dt>Ready</dt><dd>{eta || "…"}</dd>
    </dl>
  );
  /** Everything a normal print needs, on one screen: what it is, what for, which colour, and the button. */
  const simplePanel = !model ? (
    <>
      <div className="step-head"><h2>Print a part</h2><p className="muted">Open a model from your CAD program. Then pick what it is for and a colour, and add it to the pool.</p></div>
      <a className="btn self-start" href="#/parts">Use one from My parts</a>
      <button className="link adv-link" onClick={() => setWorkflow("full")}>Advanced</button>
    </>
  ) : (
    <>
      <ul className="simple-parts" aria-label="Parts on the plate">
        {parts.map((p) => (
          <li key={p.uid} className={parts.length > 1 && p.uid === selectedPart?.uid ? "on" : ""}>
            <button className="nm" aria-pressed={p.uid === selectedPart?.uid} onClick={() => setSelectedUid(p.uid)}><b>{p.model.name}</b><span>{p.model.dims.map((d) => Math.round(d * p.transform.scale)).join(" × ")} mm</span></button>
            <button className="mini" disabled={busy || parts.length >= MAX_PARTS} aria-label={`One more ${p.model.name}`} title="Print one more of this" onClick={() => addCopies(p.uid, 1)}><Copy size={14} /></button>
            <button className="mini" disabled={uploading} aria-label={`Remove ${p.model.name}`} title="Remove" onClick={() => removePart(p.uid)}><X size={14} /></button>
          </li>
        ))}
        <li><button className="link" disabled={busy || parts.length >= MAX_PARTS} onClick={() => addInput.current?.click()}>Add another file</button></li>
      </ul>
      {overlapPairs.length > 0 && <p className="notice warning">Two parts touch each other. <button className="mini" disabled={busy} onClick={() => arrangeAll(parts)}>Arrange them</button></p>}
      {warnings.map((c) => <p key={c.text} className="notice warning">{c.text}</p>)}
      {goalsBlock}
      {!goal && <p className="goal-note muted">Using your own advanced settings. Pick one above to go back to ours.</p>}
      <section className="simple-pick" aria-label="Colour">
        {(loaded ?? []).length > 1 && <div className="chips" role="radiogroup" aria-label="Material">
          {(loaded ?? []).map((m) => <button key={m.material} role="radio" aria-checked={filament === m.material} className={"chip" + (filament === m.material ? " on" : "")} onClick={() => setFilament(m.material)}>{m.material}</button>)}
        </div>}
        {loaded === null && <p className="muted">Checking what is loaded in the printers…</p>}
        {noFilament ? noFilamentNote : colourPicker}
        {fleetNozzles.length > 1 && <div className="chips" role="radiogroup" aria-label="Nozzle size">
          {fleetNozzles.map((n) => <button key={n} role="radio" aria-checked={nozzle === n} className={"chip" + (nozzle === n ? " on" : "")} onClick={() => changeNozzle(n)}>{n} mm nozzle</button>)}
        </div>}
      </section>
      {(!!settings.enable_support || worstOverhang >= SUPPORT_AT) && (
        <p className={"notice " + (settings.enable_support ? "info" : "warning")} role="status">
          {settings.enable_support ? "Supports hold up the parts that hang in the air. You peel them off afterwards." : `About ${Math.round(worstOverhang)}% of this part hangs in the air, so without supports it will probably fail.`}
          <button className="mini" onClick={() => { supportTouched.current = true; setAutoSupport(false); setSettings((st) => ({ ...st, enable_support: !st.enable_support })); }}>{settings.enable_support ? "Print without supports" : "Switch supports on"}</button></p>
      )}
      <div className="simple-end">
        {sliceError ? <p className="form-error" role="alert">{sliceError} <button className="link" onClick={slice}>Try again</button></p>
          : nobody && !ready ? <p className="notice warning">No printer can start this right now ({[...new Set(assignment!.candidates.flatMap((c) => c.blockers))].slice(0, 2).join("; ")}). You can still add it: it waits until one can.</p>
          : facts || <p className="muted working" role="status">Working out the print time…</p>}
        {addExtras}
        <button className="link adv-link" onClick={() => setWorkflow("full")}>Advanced</button>
      </div>
      <div className="step-nav">{addButton}</div>
    </>
  );

  return (
    <div className={"app" + (simple ? " simple" : "")} onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) (parts.length ? addPart(f) : upload(f)); }}>
      <input ref={fileInput} type="file" hidden accept=".stl,.3mf,.obj,.step,.stp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
      <input ref={addInput} type="file" hidden accept=".stl,.3mf,.obj,.step,.stp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) addPart(f); }} />


      <header className="topbar">
        <span className="spacer" />
        <span className="muted engine-note">{catalog.slicer_mode === "mock" ? "Mock slicer: perimeters only, not real G-code" : `${catalog.engine} engine`}</span>
      </header>

      <aside className="panel">
        {!simple ? (
          <>
            <div className="adv-head"><h2>Advanced</h2><button className="mini" onClick={() => setWorkflow("guided")}>Simple view</button></div>
            {modelBlock}
            {printerCard}
            {filamentCard}
            {goalsBlock}
            {fullSettings}
            {addExtras}
          </>
        ) : simplePanel}
      </aside>

      <main className="viewport">
        <Viewport parts={viewParts} selectedUid={selectedPart?.uid ?? null} onSelect={setSelectedUid} onOverlap={setOverlapPairs} bed={bed} gcode={gcode} mode={mode}
          layerRange={layerRange} onLayerCount={onLayerCount} fitSignal={fitSignal}
          pickFace={pickFace} onPickFace={(n) => { setPickFace(false); orientTo("face", n); }}
          overhangAngle={mode === "prepare" ? (Number(settings.support_threshold_angle) || 45) : null} showOverhang={showOverhang} onOverhang={onOverhang}
          hiddenFeatures={hidden} showTravel={travel} progress={progress} onFeatures={setFeatures}
          moveMode={tool === "move" && mode === "prepare"}
          onMove={(uid, position) => setParts((ps) => ps.map((x) => (x.uid === uid ? { ...x, transform: { ...x.transform, position } } : x)))} />

        {!simple && <div className="mode-toggle">
          <button className={mode === "prepare" ? "btn primary" : "btn"} onClick={() => setMode("prepare")}>PREPARE</button>
          <button className={mode === "preview" ? "btn primary" : "btn"} disabled={!gcode} onClick={() => setMode("preview")}>PREVIEW</button>
        </div>}

        {!parts.length && (
          <div className="empty">
            <button className="btn primary big" onClick={() => fileInput.current?.click()} disabled={busy}>
              {busy ? "Uploading…" : "Open a model"}
            </button>
            <p className="muted">or drop an STL / 3MF / OBJ / STEP file anywhere</p>
          </div>
        )}

        {model && simple && (
          <div className="tools simple">
            <button aria-expanded={tool === "rotate"} className={tool === "rotate" ? "on" : ""} onClick={() => setTool(tool === "rotate" ? null : "rotate")}><RotateCw size={18} /> Turn</button>
            <button disabled={uploading} title="Turn the part so it needs the least support" onClick={() => orientTo("auto")}><Sparkles size={18} /> Best way up</button>
            {tool === "rotate" && <div className="turns" role="group" aria-label="Turn the part">
              {([["x", "Tip back"], ["y", "Tip sideways"], ["z", "Spin"]] as const).map(([ax, label]) => <button key={ax} className="btn" onClick={() => setTransform((t) => ({ ...t, rotation: quarterTurn(t.rotation, ax) }))}>{label}</button>)}
            </div>}
          </div>
        )}
        {model && simple && mode === "preview" && layerCount > 1 && (
          <label className="look-inside">Look inside
            <input type="range" min={1} max={layerCount} value={layerRange[1] + 1} onChange={(e) => setLayerRange([0, +e.target.value - 1])} /></label>
        )}
        {model && !simple && mode === "prepare" && (
          <div className="tools">
            <button title="Move" className={tool === "move" ? "on" : ""} onClick={() => setTool(tool === "move" ? null : "move")}><Move3d size={20} /></button>
            <button title="Rotate" className={tool === "rotate" ? "on" : ""} onClick={() => setTool(tool === "rotate" ? null : "rotate")}><RotateCw size={20} /></button>
            <button title="Scale" className={tool === "scale" ? "on" : ""} onClick={() => setTool(tool === "scale" ? null : "scale")}><Scaling size={20} /></button>
            <button title="Lay flat: then click the face of the part that should lie on the bed" aria-pressed={pickFace} className={pickFace ? "on" : ""} disabled={busy}
              onClick={() => { setPickFace(!pickFace); if (!pickFace) setTool(null); }}><ArrowDownToLine size={20} /></button>
            <button title="Auto-orient: turn the part to need the least support" disabled={busy} onClick={() => orientTo("auto")}><Sparkles size={20} /></button>
            <button title="Show the faces that will need support (an estimate)" aria-pressed={showOverhang} className={showOverhang ? "on" : ""}
              onClick={() => setShowOverhang(!showOverhang)}><AlertTriangle size={20} /></button>
            <button title="Reset view" onClick={() => setFitSignal((n) => n + 1)}><Maximize size={20} /></button>
            {pickFace && <div className="popover"><p className="hint">Click the face of the part that should lie on the bed.</p></div>}
            {tool === "move" && (
              <div className="popover">
                {(["X", "Y"] as const).map((ax, i) => (
                  <label key={ax}><b>{ax}</b>
                    <input type="number" step={1} value={Math.round(transform.position[i] * 10) / 10} aria-label={`Position ${ax} in millimetres from the middle of the bed`}
                      onChange={(e) => { const p = [...transform.position] as [number, number]; p[i] = Number(e.target.value) || 0; setTransform({ ...transform, position: p }); }} />
                    <span>mm</span><span />
                  </label>
                ))}
                <div className="actions">
                  <button className="mini" disabled={busy || (parts.length === 1 && !transform.position[0] && !transform.position[1])}
                    title={parts.length > 1 ? "Let the slicer lay out every part" : "Let the slicer place the part (the middle of the bed)"}
                    onClick={() => { if (parts.length > 1) arrangeAll(parts); else { setTransform({ ...transform, position: [0, 0] }); setMessage({ kind: "ok", text: "The slicer will place the part" }); } }}>Auto-arrange{parts.length > 1 ? " all" : ""}</button>
                </div>
                <p className="hint">Drag a part on the bed, or type a position for the selected one. 0, 0 is the middle of the bed; parts stay where you put them and stop at their neighbours.</p>
              </div>
            )}
            {tool === "rotate" && (
              <div className="popover">
                {(["X", "Y", "Z"] as const).map((ax, i) => (
                  <label key={ax}><b>{ax}</b>
                    <input type="number" step={15} value={transform.rotation[i]} aria-label={`Rotate ${ax} degrees`}
                      onChange={(e) => { const r = [...transform.rotation] as [number, number, number]; r[i] = Number(e.target.value); setTransform({ ...transform, rotation: r }); }} />
                    <span>°</span>
                    <button className="mini" onClick={() => { const r = [...transform.rotation] as [number, number, number]; r[i] = (r[i] + 90) % 360; setTransform({ ...transform, rotation: r }); }}>+90°</button>
                  </label>
                ))}
                <div className="actions">
                  <button className="mini" disabled={busy} onClick={() => setTransform({ ...transform, rotation: [0, 0, 0] })}>Reset</button>
                </div>
              </div>
            )}
            {tool === "scale" && (
              <div className="popover scale">
                <label>Scale <input aria-label="Scale percent" type="number" min={1} step={5} value={Math.round(transform.scale * 100)}
                  onChange={(e) => Number(e.target.value) > 0 && setTransform({ ...transform, scale: Number(e.target.value) / 100 })} /><span>%</span></label>
              </div>
            )}
          </div>
        )}

        {!simple && mode === "preview" && gcode && features.length > 0 && (
          <div className="gcode-panel" role="group" aria-label="G-code view">
            <div className="playback">
              <button className="mini" aria-label={playing ? "Pause playback" : "Play the print"} title={playing ? "Pause" : "Play the print layer by layer"}
                onClick={() => { if (playing) { setPlaying(false); } else { if (progress == null || progress >= 1) setProgress(0); setPlaying(true); } }}>
                {playing ? <Pause size={14} /> : <Play size={14} />}
              </button>
              <input type="range" min={0} max={1000} value={Math.round((progress ?? 1) * 1000)} aria-label="Playback position"
                onChange={(e) => { setPlaying(false); setProgress(Number(e.target.value) / 1000); }} />
              <button className="mini" disabled={progress == null} onClick={() => { setPlaying(false); setProgress(null); }}>All</button>
            </div>
            <ul className="legend">
              {features.filter((f) => f.name !== TRAVEL).map((f) => (
                <li key={f.name}>
                  <label>
                    <input type="checkbox" checked={!hidden.includes(f.name)}
                      onChange={(e) => setHidden(e.target.checked ? hidden.filter((h) => h !== f.name) : [...hidden, f.name])} />
                    <i style={{ background: hex(f.color) }} />{f.name}
                  </label>
                </li>
              ))}
              {features.some((f) => f.name === TRAVEL) && (
                <li><label><input type="checkbox" checked={travel} onChange={(e) => setTravel(e.target.checked)} /><i style={{ background: hex(features.find((f) => f.name === TRAVEL)!.color) }} />Travel moves</label></li>
              )}
            </ul>
          </div>
        )}

        {!simple && mode === "preview" && layerCount > 1 && (
          <div className="layer-slider" title="Layer range">
            <Layers size={16} />
            <input type="range" className="v" min={0} max={layerCount - 1} value={layerRange[0]} aria-label="Bottom layer"
              onChange={(e) => setLayerRange([Math.min(+e.target.value, layerRange[1]), layerRange[1]])} />
            <input type="range" className="v" min={0} max={layerCount - 1} value={layerRange[1]} aria-label="Top layer"
              onChange={(e) => setLayerRange([layerRange[0], Math.max(+e.target.value, layerRange[0])])} />
            <span className="readout">{layerRange[0] + 1}–{layerRange[1] + 1} / {layerCount}</span>
          </div>
        )}

        {message && <div className={"toast " + message.kind} role="status" onClick={() => setMessage(null)}>{message.text}</div>}

        {!simple && <div className="bottombar">
          <span className="filename">{plateName}{ready && <small>{[job!.printer_name, fmtTime(job!.stats?.time_s), job!.stats?.filament_g != null && `${job!.stats.filament_g} g`, `${job!.stats?.layers ?? "?"} layers`].filter(Boolean).join(" · ")}</small>}</span>
          <a className={"btn" + (ready ? "" : " disabled")} href={ready ? gcodeUrl(job!.id) : undefined} aria-label="Download G-code" title="Download G-code"><Download size={16} /></a>
          <>
            <button className="btn" disabled={!model || busy || overlapPairs.length > 0 || !assignment?.chosen && !manualPrinter} onClick={slice}>
              <Play size={14} /> {busy && job?.state === "slicing" ? "SLICING…" : "SLICE"}
            </button>
            {addButton}
            {user.can?.queue && <>{printers.some((p) => p.timelapse) && <label className="lapse-toggle" title="Record a timelapse of this print"><input type="checkbox" checked={lapse} onChange={(e) => setLapse(e.target.checked)} disabled={!ready || job?.printed} /> Timelapse</label>}
            <button className="btn go" disabled={!ready || busy || job?.printed} onClick={print} title="Operators: start it now on this printer, ahead of the pool">{job?.printed ? "SENT" : "PRINT NOW"}</button></>}
          </>
        </div>}
      </main>

      {modal === "submit" && model && <SubmitModal user={user} spec={{ ...plateSpec(parts), filament, preset, settings, goal, colour }} onClose={() => setModal(null)}
        onDone={sent} />}
      {modal === "terms" && <TermsDialog onAccepted={() => addToPool(true)} onClose={() => setModal(null)} />}
    </div>
  );
}
