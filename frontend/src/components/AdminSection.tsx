import { useCallback, useEffect, useState } from "react";
import { Download, Trash2, X } from "lucide-react";
import { api, type Period, type QuotaCycle, type GroupDef, type RoleDef, type NotifyOverview, type AuditEntry, type Catalog, type Gateway, type Features, type PipelineSettings, type Printer, type PrinterInput, type ProbeResult, type Stats, type StorageInfo, type User } from "../api";

export type AdminTab = "printers" | "gateways" | "notifications" | "users" | "roles" | "groups" | "rules" | "periods" | "features" | "storage" | "pipeline" | "audit";
type Props = { section: AdminTab; catalog: Catalog; me: User; onPrintersChanged: () => void; onUserChanged: () => void };
const STATES = ["IDLE", "RUNNING", "PAUSE", "FAILED", "OFFLINE"];
const when = (t: number | null) => (t ? new Date(t * 1000).toLocaleString() : "never");

/** One admin section; ManagePage has the list of them. */
export default function AdminSection({ section: tab, catalog, me, onPrintersChanged, onUserChanged }: Props) {
  return (
    <div className="page-stack">
      {tab === "printers" && <PrintersTab catalog={catalog} onChanged={onPrintersChanged} />}
      {tab === "gateways" && <GatewaysTab />}
      {tab === "notifications" && <NotificationsTab />}
      {tab === "users" && <UsersTab me={me} />}
      {tab === "roles" && <RolesTab />}
      {tab === "groups" && <GroupsTab catalog={catalog} />}
      {tab === "rules" && <RulesTab />}
      {tab === "periods" && <PeriodsTab />}
      {tab === "storage" && <StorageTab />}
      {tab === "pipeline" && <PipelineTab />}
      {tab === "features" && <FeaturesTab onChanged={onUserChanged} />}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}

// ------------------------------------------------------------------ features

function FeaturesTab({ onChanged }: { onChanged: () => void }) {
  const [f, setF] = useState<Features | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.features().then(setF).catch((e) => setErr(e.message)); }, []);
  const set = async (on: boolean) => { setErr(""); try { setF(await api.setFeature("filament_tracking", on)); onChanged(); } catch (e) { setErr((e as Error).message); } };
  if (!f) return err ? <p className="form-error">{err}</p> : <p className="muted">Loading…</p>;
  const on = f.filament_tracking;
  return (
    <section className="job-card feature" aria-label="Filament tracking">
      <div className="feature-text"><h3>Filament tracking</h3>
        <p className="muted">{on ? "Operators keep a list of spools in the Print room, and each print takes its grams off the spool loaded on that printer."
          : "The spool list is hidden and no weights change. Your spools are kept. Prints made while this is off are not counted, so check the weights if you switch it back on."}</p>
        <p className="muted small-text">Choosing a loaded colour, allowances and the cost report work either way.</p></div>
      <button role="switch" aria-checked={on} aria-label="Filament tracking" className={"switch" + (on ? " on" : "")} onClick={() => set(!on)}><i aria-hidden="true" />{on ? "On" : "Off"}</button>
      {err && <p className="form-error" role="alert">{err}</p>}
    </section>
  );
}

// ------------------------------------------------------------------ roles (3.0)

function RolesTab() {
  const [data, setData] = useState<{ roles: RoleDef[]; rights: { id: string; label: string }[] } | null>(null);
  const [sel, setSel] = useState("operator");
  const [draft, setDraft] = useState<{ name: string; desc: string; rights: string[] } | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(() => api.roles().then(setData).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const cur = data?.roles.find((r) => r.id === sel) ?? data?.roles[0];
  useEffect(() => { if (cur) setDraft({ name: cur.name, desc: cur.desc ?? "", rights: cur.rights }); }, [cur?.id, data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<unknown>, ok: string) => { setErr(""); setMsg(""); try { await fn(); setMsg(ok); load(); } catch (e) { setErr((e as Error).message); } };
  if (!data || !cur || !draft) return <p className="muted">Loading…</p>;
  return (
    <>
      <p className="muted">A person has one role in each group they belong to; their rights for that group's prints, printers and members come from it. Admin is fixed; the others can be changed, and you can add your own.</p>
      <div className="split">
        <div className="side-list">
          {data.roles.map((r) => (
            <button key={r.id} className={"li" + (r.id === cur.id ? " on" : "")} onClick={() => setSel(r.id)}>
              <span><b>{r.name}</b><span className="muted small-text"> · {r.people} {r.people === 1 ? "person" : "people"}</span></span>
              <span className={"tg" + (r.locked ? " tg-y" : r.builtin ? "" : " tg-pin")}>{r.locked ? "Fixed" : r.builtin ? "Built in" : "Custom"}</span></button>
          ))}
          <button className="btn" onClick={() => act(async () => { const r = await api.addRole({ name: `New role ${data.roles.length}`, desc: "", rights: [] }); setSel(r.id); }, "Role added")}>New role</button>
        </div>
        <div className="side-detail">
          <div className="row-actions">
            <input value={draft.name} disabled={cur.locked} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label="Role name" className="name-input" />
            {!cur.locked && <button className="btn primary" onClick={() => act(() => api.updateRole(cur.id, draft), "Saved")}>Save</button>}
            {!cur.builtin && <button className="btn danger" onClick={() => confirm(`Delete ${cur.name}? People holding it become Members.`) && act(async () => { await api.deleteRole(cur.id); setSel("operator"); }, "Deleted")}>Delete</button>}
          </div>
          <input value={draft.desc} disabled={cur.locked} placeholder="What this role is for" onChange={(e) => setDraft({ ...draft, desc: e.target.value })} aria-label="Description" />
          {cur.locked && <p className="tg tg-y self-start">Admin always has every right</p>}
          <div className="rights-grid">
            {data.rights.map((r) => {
              const on = draft.rights.includes(r.id);
              return <label key={r.id} className={"right" + (on ? " on" : "") + (cur.locked ? " locked" : "")}><input type="checkbox" checked={on} disabled={cur.locked}
                onChange={() => setDraft({ ...draft, rights: on ? draft.rights.filter((x) => x !== r.id) : [...draft.rights, r.id] })} /> {r.label}</label>;
            })}
          </div>
          <p className="muted small-text">Never delegable (admins only): people across all groups, roles, groups, printer set-up, gateways, notification channels, storage, pipeline settings, audit log and the dashboard.</p>
          {msg && <p className="ok-note" role="status">{msg}</p>}{err && <p className="form-error" role="alert">{err}</p>}
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ groups (3.0)

function GroupsTab({ catalog }: { catalog: Catalog }) {
  const [groups, setGroups] = useState<GroupDef[]>([]);
  const [roles, setRoles] = useState<RoleDef[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; desc: string; default_role: string; max_print_h: number | null; quota_hours: number | null; quota_g: number | null;
    approve_over_h: number | null; approve_over_g: number | null; approve_materials: string[] } | null>(null);
  const [appoint, setAppoint] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(() => Promise.all([api.adminGroups().then(setGroups), api.roles().then((r) => setRoles(r.roles))]).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const cur = groups.find((g) => g.id === sel) ?? groups[0];
  useEffect(() => { if (cur) setDraft({ name: cur.name, desc: cur.desc ?? "", default_role: cur.default_role, max_print_h: cur.max_print_h ?? null, quota_hours: cur.quota_hours ?? null, quota_g: cur.quota_g ?? null,
    approve_over_h: cur.approve_over_h ?? null, approve_over_g: cur.approve_over_g ?? null, approve_materials: cur.approve_materials ?? [] }); }, [cur?.id, groups]);   // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<unknown>, ok: string) => { setErr(""); setMsg(""); try { await fn(); setMsg(ok); load(); } catch (e) { setErr((e as Error).message); } };
  if (!cur || !draft) return <p className="muted">Loading…</p>;
  return (
    <div className="split">
      <div className="side-list">
        {groups.map((g) => (
          <button key={g.id} className={"li" + (g.id === cur.id ? " on" : "")} onClick={() => setSel(g.id)}>
            <span><b>{g.name}</b><span className="muted small-text"> · {g.members} {g.members === 1 ? "person" : "people"}</span></span>{g.default && <span className="tg tg-pin">Default</span>}</button>
        ))}
        <button className="btn" onClick={() => { const n = prompt("Name of the new group"); if (n?.trim()) act(async () => { const g = await api.addGroup({ name: n.trim(), desc: "", default_role: "member" }); setSel(g.id); }, "Group added"); }}>New group</button>
      </div>
      <div className="side-detail">
        <label className="plate-field">Name<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
        <label className="plate-field">Description<input value={draft.desc} onChange={(e) => setDraft({ ...draft, desc: e.target.value })} /></label>
        <label className="plate-field">Role for new members<select value={draft.default_role} onChange={(e) => setDraft({ ...draft, default_role: e.target.value })}>
          {roles.filter((r) => r.id !== "admin").map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label className="plate-field">Longest print the pool accepts (hours)
          <input type="number" min={0.5} step={0.5} value={draft.max_print_h ?? ""} placeholder="No limit"
            onChange={(e) => setDraft({ ...draft, max_print_h: e.target.value === "" ? null : Number(e.target.value) })} />
          <span className="muted small-text">Longer prints for this group are refused at Submit. Leave empty for no limit.</span></label>
        <div className="form-grid">
          <label className="plate-field">Print hours per member per quota period
            <input type="number" min={0} step={1} value={draft.quota_hours ?? ""} placeholder="No quota"
              onChange={(e) => setDraft({ ...draft, quota_hours: e.target.value === "" ? null : Number(e.target.value) })} /></label>
          <label className="plate-field">Filament per member per quota period (g)
            <input type="number" min={0} step={50} value={draft.quota_g ?? ""} placeholder="No quota"
              onChange={(e) => setDraft({ ...draft, quota_g: e.target.value === "" ? null : Number(e.target.value) })} /></label>
        </div>
        <p className="muted small-text">Allowances start again every week, month or term, as set in the Quota period tab (the same for every group). Members are warned at 80%; a print that would go over is refused. The group's operators can top a person up.</p>
        <h4>Prints that need approval</h4>
        <div className="form-grid">
          <label className="plate-field">Longer than (hours)
            <input type="number" min={0.5} step={0.5} value={draft.approve_over_h ?? ""} placeholder="Never"
              onChange={(e) => setDraft({ ...draft, approve_over_h: e.target.value === "" ? null : Number(e.target.value) })} /></label>
          <label className="plate-field">More filament than (g)
            <input type="number" min={1} step={10} value={draft.approve_over_g ?? ""} placeholder="Never"
              onChange={(e) => setDraft({ ...draft, approve_over_g: e.target.value === "" ? null : Number(e.target.value) })} /></label>
        </div>
        <fieldset className="mat-pick"><legend>In these materials</legend>
          {Object.keys(catalog.filaments).map((m) => (
            <label key={m} className="check"><input type="checkbox" checked={draft.approve_materials.includes(m)}
              onChange={(e) => setDraft({ ...draft, approve_materials: e.target.checked ? [...draft.approve_materials, m] : draft.approve_materials.filter((x) => x !== m) })} /> {m}</label>
          ))}</fieldset>
        <p className="muted small-text">These prints wait for one of the group's operators (anyone whose role has "Approve or reject prints"). A role can also require approval for every print (Roles tab). Admins and approvers never wait for their own prints.</p>
        <div className="row-actions"><button className="btn primary" onClick={() => act(() => api.updateGroup(cur.id, draft), "Saved")}>Save</button>
          {!cur.default && <button className="btn" onClick={() => act(() => api.makeDefaultGroup(cur.id), "Now the default group")}>Make default</button>}
          {!cur.default && <button className="btn danger" onClick={() => confirm(`Delete ${cur.name}? Its jobs stay and count against the default group.`) && act(async () => { await api.deleteGroup(cur.id); setSel(null); }, "Deleted")}>Delete</button>}</div>
        {cur.default && <p className="tg tg-y self-start">Default group: everyone is in it; it cannot be deleted</p>}
        <h4>Operators</h4>
        <p className="muted">{cur.operators.length ? cur.operators.join(", ") : "None yet."} Operators manage the group's members themselves on their My groups page.</p>
        <form className="row-actions" onSubmit={(e) => { e.preventDefault(); if (appoint.trim()) act(async () => { await api.addMember(cur.id, appoint.trim(), "operator"); setAppoint(""); }, "Operator appointed"); }}>
          <input value={appoint} onChange={(e) => setAppoint(e.target.value)} placeholder="Email of a new operator" aria-label="Email of a new operator" />
          <button className="btn" disabled={!appoint.trim()}>Appoint operator</button></form>
        <h4>Printers only for this group</h4>
        <p className="muted">{cur.only_printers.length ? cur.only_printers.map((p) => p.name).join(", ") : "None. Limit a printer to groups in the Printers tab (edit the printer)."}</p>
        {msg && <p className="ok-note" role="status">{msg}</p>}{err && <p className="form-error" role="alert">{err}</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ terms and safety (3.6)

function RulesTab() {
  const [text, setText] = useState("");
  const [cur, setCur] = useState<{ version: number; updated: number; by: string } | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => { api.terms().then((t) => { setText(t.terms?.text ?? ""); setCur(t.terms); }).catch((e) => setErr(e.message)); }, []);
  const publish = async (body: string) => {
    setErr(""); setMsg("");
    try { const t = await api.publishTerms(body); setCur(t.text ? t : null); setText(t.text); setMsg(t.text ? `Published version ${t.version}. Everyone accepts it before their next print.` : "Switched off: nobody is asked to accept terms."); window.dispatchEvent(new Event("user-changed")); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <>
      <p className="muted">People read and accept these before their first print. Publishing a change asks everyone to accept again before their next print. Each acceptance is in the audit log.</p>
      <p className="muted small-text">{cur ? `Version ${cur.version}, published ${when(cur.updated)} by ${cur.by}.` : "No terms are set, so nobody is asked."}</p>
      <textarea className="terms-edit" rows={14} value={text} maxLength={20000} onChange={(e) => setText(e.target.value)} aria-label="Terms and safety rules"
        placeholder={"For example:\n1. Stay within the printing rules of the society.\n2. Never print weapons or parts of them.\n3. Collect your print within 48 hours."} />
      {msg && <p className="ok-note" role="status">{msg}</p>}{err && <p className="form-error" role="alert">{err}</p>}
      <div className="row-actions">
        <button className="btn primary" disabled={!text.trim()} onClick={() => confirm("Publish these terms? Everyone will be asked to accept them before their next print.") && publish(text)}>Publish</button>
        {cur && <button className="btn danger" onClick={() => confirm("Switch the terms off? Nobody will be asked to accept anything.") && publish("")}>Switch off</button>}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ term dates (3.2)

const day = (t: number) => { const d = new Date(t * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fromDay = (s: string, end = false) => new Date(`${s}T00:00:00`).getTime() / 1000 + (end ? 86400 : 0);

function PeriodsTab() {
  const [rows, setRows] = useState<{ id?: string; name: string; start: string; end: string }[] | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [cycle, setCycle] = useState<{ cycle: QuotaCycle; current: Period | null } | null>(null);
  const show = (ps: Period[]) => setRows(ps.map((p) => ({ id: p.id, name: p.name, start: day(p.start), end: day(p.end - 86400) })));
  useEffect(() => { api.periods().then(show).catch((e) => setErr(e.message)); api.quotaCycle().then(setCycle).catch(() => {}); }, []);
  if (!rows || !cycle) return <p className="muted">Loading…</p>;
  const pick = async (c: QuotaCycle) => { setErr(""); setMsg(""); try { setCycle(await api.setQuotaCycle(c)); setMsg("Quota period saved."); } catch (e) { setErr((e as Error).message); } };
  const set = (i: number, k: "name" | "start" | "end", v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const save = async () => {
    setErr(""); setMsg("");
    try {
      if (rows.some((r) => !r.name.trim() || !r.start || !r.end)) throw new Error("Every term needs a name, a first day and a last day");
      show(await api.setPeriods(rows.map((r) => ({ id: r.id, name: r.name.trim(), start: fromDay(r.start), end: fromDay(r.end, true) }))));
      setMsg("Term dates saved.");
    } catch (e) { setErr((e as Error).message); }
  };
  const now = Date.now() / 1000;
  return (
    <>
      <fieldset className="mat-pick cycle-pick"><legend>Every group's quota starts again</legend>
        {([["week", "Every week (Monday)"], ["month", "Every month (the 1st)"], ["term", "Every term (the dates below)"]] as const).map(([c, label]) => (
          <label key={c} className="check"><input type="radio" name="cycle" checked={cycle.cycle === c} onChange={() => pick(c)} /> {label}</label>))}
      </fieldset>
      <p className="muted small-text">{cycle.current ? `Now counting: ${cycle.current.name}, until ${new Date(cycle.current.end * 1000).toLocaleDateString([], { day: "numeric", month: "short" })}.` : "No term covers today, so there is no quota right now."} Top-ups last until the period ends.</p>
      <h4>Term dates</h4>
      <p className="muted">{cycle.cycle === "term" ? "Quotas count prints submitted during a term and start again at the next one. Outside every term, there is no quota." : "Not used for quotas while they start again every " + cycle.cycle + ", but the filament cost report still offers each term."}</p>
      {rows.map((r, i) => {
        const live = r.start && r.end && fromDay(r.start) <= now && now < fromDay(r.end, true);
        return (
          <div key={r.id ?? `new${i}`} className="period-row">
            <label className="plate-field"><span>Name {live && <span className="tg tg-pin">Now</span>}</span><input value={r.name} maxLength={40} placeholder="Autumn term" onChange={(e) => set(i, "name", e.target.value)} /></label>
            <label className="plate-field">First day<input type="date" value={r.start} onChange={(e) => set(i, "start", e.target.value)} /></label>
            <label className="plate-field">Last day<input type="date" value={r.end} onChange={(e) => set(i, "end", e.target.value)} /></label>
            <button className="icon" aria-label={`Remove ${r.name || "this term"}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
        );
      })}
      {!rows.length && <p className="muted">No terms yet.</p>}
      {msg && <p className="ok-note" role="status">{msg}</p>}{err && <p className="form-error" role="alert">{err}</p>}
      <div className="row-actions">
        <button className="btn" onClick={() => setRows([...rows, { name: "", start: "", end: "" }])}>Add a term</button>
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ notifications

function NotificationsTab() {
  const [data, setData] = useState<NotifyOverview | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["failed", "print_paused", "print_error", "printer_lost", "plate_waiting"]);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(() => api.notifications().then(setData).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const toggle = (list: string[], k: string) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const label = (k: string) => data?.events.find((e) => e.kind === k)?.label ?? k;
  const when = (t: number) => new Date(t * 1000).toLocaleString();
  const act = async (fn: () => Promise<unknown>, ok = "") => { setErr(""); setMsg(""); try { await fn(); setMsg(ok); load(); } catch (e) { setErr((e as Error).message); } };
  return (
    <>
      <p className="muted">Everyone gets email about their own prints, and can switch each kind off from the account menu. Operators also get email for printer
        problems. Here you can add shared Discord channels (for example an operators' channel) and choose which events post to them. Channel posts include
        names and file names.</p>
      {data?.channels.map((c) => (
        <div className="fleet-row" key={c.id}>
          <div className="fleet-main">
            <strong>{c.name}</strong>
            <span className="muted">Discord {c.url_hint} · {c.events.length ? c.events.map(label).join(", ") : "no events chosen"}</span>
          </div>
          <span className={"pill " + (c.enabled ? "idle" : "offline")}>{c.enabled ? "on" : "paused"}</span>
          <button className="btn" onClick={() => act(() => api.testChannel(c.id), `Test message sent to ${c.name}`)}>Send test</button>
          <button className="btn" onClick={() => act(() => api.updateChannel(c.id, { name: c.name, events: c.events, enabled: !c.enabled }))}>{c.enabled ? "Pause" : "Resume"}</button>
          <button className="btn danger" onClick={() => confirm(`Remove channel ${c.name}?`) && act(() => api.deleteChannel(c.id))}><Trash2 size={14} /> Remove</button>
        </div>
      ))}
      {data && !data.channels.length && <p className="muted">No shared channels yet.</p>}
      <div className="manual">
        <strong>Add a Discord channel</strong>
        <input placeholder="Channel name (for example Operators)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Channel name" />
        <input placeholder="Webhook address (https://discord.com/api/webhooks/…)" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Discord webhook address" autoComplete="off" />
        <div className="notify-events" role="group" aria-label="Events for this channel">
          {data?.events.map((e) => (
            <label className="check-row" key={e.kind}><input type="checkbox" checked={events.includes(e.kind)} onChange={() => setEvents(toggle(events, e.kind))} /> {e.label}</label>
          ))}
        </div>
        <button className="btn primary" disabled={!name.trim() || !url.trim()}
          onClick={() => act(async () => { await api.addChannel({ name: name.trim(), url: url.trim(), events, enabled: true }); setName(""); setUrl(""); }, "Channel added")}>Add channel</button>
      </div>
      {msg && <p className="ok-note" role="status">{msg}</p>}
      {err && <p className="form-error" role="alert">{err}</p>}
      <h4>Recent deliveries</h4>
      {data?.recent.length ? (
        <table className="audit"><thead><tr><th>When</th><th>Event</th><th>Channel</th><th>To</th><th>Result</th></tr></thead>
          <tbody>{data.recent.slice(0, 30).map((r, i) => <tr key={i}><td>{when(r.at)}</td><td>{label(r.kind)}</td><td>{r.channel}</td><td>{r.to}</td><td>{r.ok ? "sent" : `failed: ${r.error}`}</td></tr>)}</tbody></table>
      ) : <p className="muted">Nothing sent since the server started.</p>}
    </>
  );
}

// ------------------------------------------------------------------ printers

const EMPTY: PrinterInput & { access_code: string } = { name: "", model: "", host: "", port: 8883, serial: "", access_code: "", hardened_nozzle: false, enabled: true };

function PrintersTab({ catalog, onChanged }: { catalog: Catalog; onChanged: () => void }) {
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const load = useCallback(() => api.printers().then(setPrinters), []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  const changed = () => { load(); onChanged(); };

  return (
    <>
      <p className="muted">Printers connect over LAN-mode MQTT (port 8883), either from this server (it must reach them) or through a gateway running
        on their network (see Gateways). Access codes are stored encrypted and are never shown again.</p>
      {printers.map((p) => (
        <div key={p.id} className="admin-printer">
          <div className="fleet-row">
            <div className="fleet-main">
              <strong>{p.name}{!p.enabled && <span className="pill offline">disabled</span>}</strong>
              <span className="muted">{p.model} · {p.bed_type} · {p.host ? `${p.host}:${p.port}` : "manual (no connection)"}{p.gateway ? " · via gateway" : ""}{p.has_access_code ? " · code saved" : ""}</span>
              {p.status.error && <span className="form-error">{p.status.error}</span>}
            </div>
            <span className={"pill " + p.status.state.toLowerCase()}>{p.status.state}</span>
            <div className="ams">
              {(p.status.ams ?? []).map((s) => <span key={s.slot} className="slot" style={{ background: s.color, color: textOn(s.color) }} title={`${s.type} ${s.remain}%`}>{s.type}</span>)}
            </div>
            <button className="btn" onClick={() => setEditing(editing === p.id ? null : p.id)}>{editing === p.id ? "Close" : "Edit"}</button>
          </div>
          {editing === p.id && <PrinterForm catalog={catalog} printer={p} onDone={() => { setEditing(null); changed(); }} />}
        </div>
      ))}
      {!printers.length && <p className="muted">No printers yet.</p>}
      {editing === "new"
        ? <PrinterForm catalog={catalog} onDone={() => { setEditing(null); changed(); }} />
        : <button className="btn primary" onClick={() => setEditing("new")}>Add printer</button>}
    </>
  );
}

function PrinterForm({ catalog, printer, onDone }: { catalog: Catalog; printer?: Printer; onDone: () => void }) {
  const [gateways, setGateways] = useState<Gateway[]>([]);
  useEffect(() => { api.gateways().then(setGateways).catch(() => undefined); }, []);
  const models = Object.keys(catalog.printer_models);
  const filaments = Object.keys(catalog.filaments);
  const [f, setF] = useState({
    ...EMPTY, model: printer?.model ?? models[0], name: printer?.name ?? "", host: printer?.host ?? "", port: printer?.port ?? 8883,
    serial: printer?.serial ?? "", hardened_nozzle: !!printer?.hardened_nozzle, enabled: printer?.enabled ?? true,
    bed_type: printer?.bed_type ?? catalog.default_bed_type, gateway: printer?.gateway ?? "", nozzle_mm: printer?.nozzle_mm ?? 0.4,
    groups: printer?.groups ?? ([] as string[]),
  });
  const [allGroups, setAllGroups] = useState<GroupDef[]>([]);
  useEffect(() => { api.adminGroups().then(setAllGroups).catch(() => {}); }, []);
  const [err, setErr] = useState("");
  const [probe, setProbe] = useState<ProbeResult | "testing" | null>(null);
  const live = !!f.host;

  const body = (): PrinterInput => ({
    name: f.name, model: f.model, host: f.host || null, port: Number(f.port) || 8883, serial: f.serial || null,
    access_code: f.access_code || null, hardened_nozzle: f.hardened_nozzle, enabled: f.enabled, bed_type: f.bed_type, nozzle_mm: f.nozzle_mm, gateway: f.gateway || null,
    groups: f.groups,
  });
  const save = async () => {
    setErr("");
    try { printer ? await api.updatePrinter(printer.id, body()) : await api.addPrinter(body()); onDone(); }
    catch (e) { setErr((e as Error).message); }
  };
  const test = async () => {
    setErr(""); setProbe("testing");
    try {
      setProbe(await api.testPrinter({ host: f.host, port: Number(f.port) || 8883, serial: f.serial, access_code: f.access_code || undefined, printer_id: printer?.id, gateway: f.gateway || undefined }));
    } catch (e) { setProbe(null); setErr((e as Error).message); }
  };
  const patchManual = async (status: Printer["status"]) => {
    if (!printer) return;
    await api.updatePrinter(printer.id, { ...body(), status });
    onDone();
  };
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });

  return (
    <div className="printer-form">
      <div className="form-grid">
        <input placeholder="Name (e.g. Bay 1 – P1S)" value={f.name} onChange={(e) => set("name", e.target.value)} aria-label="Name" />
        <select value={f.model} onChange={(e) => set("model", e.target.value)} aria-label="Model">{models.map((m) => <option key={m}>{m}</option>)}</select>
        <input placeholder="Printer IP / hostname" value={f.host} onChange={(e) => set("host", e.target.value)} aria-label="Host" />
        <input placeholder="MQTT port" type="number" value={f.port} onChange={(e) => set("port", Number(e.target.value))} aria-label="Port" />
        <input placeholder="Serial number" value={f.serial} onChange={(e) => set("serial", e.target.value)} aria-label="Serial" />
        <input placeholder={printer?.has_access_code ? "Access code (leave blank to keep)" : "LAN access code"} type="password" autoComplete="new-password"
          value={f.access_code} onChange={(e) => set("access_code", e.target.value)} aria-label="Access code" />
        <label className="plate-field">Build plate
          <select value={f.bed_type} onChange={(e) => set("bed_type", e.target.value)} aria-label="Build plate">
            {catalog.bed_types.map((b) => <option key={b}>{b}</option>)}
          </select>
        </label>
        <label className="plate-field">Nozzle
          <select value={f.nozzle_mm} onChange={(e) => set("nozzle_mm", Number(e.target.value))} aria-label="Nozzle size"
            title="A connected printer reports its own nozzle size, which takes over from this">
            {catalog.nozzles.map((n) => <option key={n} value={n}>{n} mm</option>)}
          </select>
        </label>
        <label className="plate-field">Connected through
          <select value={f.gateway} onChange={(e) => set("gateway", e.target.value)} aria-label="Connected through">
            <option value="">This server (direct)</option>
            {gateways.map((g) => <option key={g.id} value={g.id}>{g.name}{g.online ? "" : " (offline)"}</option>)}
          </select>
        </label>
        <fieldset className="plate-field group-limit"><legend>Who may use it</legend>
          <label className="check"><input type="radio" checked={!f.groups.length} onChange={() => setF({ ...f, groups: [] })} /> Everyone (shared)</label>
          <label className="check"><input type="radio" checked={!!f.groups.length} onChange={() => setF({ ...f, groups: allGroups.filter((g) => !g.default).slice(0, 1).map((g) => g.id) })} disabled={!allGroups.some((g) => !g.default)} /> Only these groups</label>
          {!!f.groups.length && allGroups.filter((g) => !g.default).map((g) => (
            <label key={g.id} className="check sub"><input type="checkbox" checked={f.groups.includes(g.id)} onChange={(e) => setF({ ...f, groups: e.target.checked ? [...f.groups, g.id] : f.groups.filter((x) => x !== g.id) })} /> {g.name}</label>
          ))}
        </fieldset>
        <label className="check"><input type="checkbox" checked={f.hardened_nozzle} onChange={(e) => set("hardened_nozzle", e.target.checked)} /> Hardened nozzle</label>
        <label className="check"><input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Enabled (eligible for jobs)</label>
      </div>
      {!live && printer && (
        <div className="manual">
          <span className="muted">No host set, so state and loaded filament are managed by hand:</span>
          <select value={printer.status.state} onChange={(e) => patchManual({ ...printer.status, state: e.target.value })} aria-label="State">{STATES.map((s) => <option key={s}>{s}</option>)}</select>
          <select value="" onChange={(e) => e.target.value && patchManual({ ...printer.status, ams: [{ slot: 0, type: e.target.value, color: "#888888", remain: 100 }] })} aria-label="Loaded filament">
            <option value="">Set loaded filament…</option>{filaments.map((x) => <option key={x}>{x}</option>)}
          </select>
        </div>
      )}
      {probe === "testing" && <p className="muted">Connecting…</p>}
      {probe && probe !== "testing" && (
        <p className={probe.ok ? "ok-note" : "form-error"} role="status">
          {probe.ok ? `Connected. Printer reports ${probe.state ?? "online"}${probe.ams?.length ? `, ${probe.ams.length} AMS slot(s)` : ""}.` : probe.error}
        </p>
      )}
      {err && <p className="form-error" role="alert">{err}</p>}
      <div className="row-actions">
        <button className="btn primary" disabled={!f.name} onClick={save}>{printer ? "Save changes" : "Add printer"}</button>
        <button className="btn" disabled={!f.host || !f.serial || (!f.access_code && !printer?.has_access_code) || probe === "testing"} onClick={test}>Test connection</button>
        {printer && <button className="btn danger" onClick={async () => { if (confirm(`Remove ${printer.name}?`)) { await api.deletePrinter(printer.id); onDone(); } }}><Trash2 size={14} /> Remove</button>}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------- gateways

function GatewaysTab() {
  const [list, setList] = useState<Gateway[]>([]);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => api.gateways().then(setList).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  const add = async () => {
    setErr("");
    try { const g = await api.addGateway(name.trim()); setFresh({ name: g.name, token: g.token }); setName(""); load(); }
    catch (e) { setErr((e as Error).message); }
  };
  const when = (t: number | null) => (t ? new Date(t * 1000).toLocaleString() : "never");
  return (
    <>
      <p className="muted">A gateway is a small program that runs on the printers' own network and connects out to this server, so this server
        needs no route to the printers. Create one here, then run it with the token shown (it is shown once):
        <code> CORE_URL={window.location.origin} GATEWAY_TOKEN=… python -m app.gateway_agent</code></p>
      {fresh && (
        <div className="manual" role="status">
          <strong>Token for {fresh.name}</strong>
          <code style={{ wordBreak: "break-all" }}>{fresh.token}</code>
          <button className="btn" onClick={() => navigator.clipboard?.writeText(fresh.token)}>Copy</button>
          <button className="btn" onClick={() => setFresh(null)}>I have saved it</button>
        </div>
      )}
      {list.map((g) => (
        <div className="fleet-row" key={g.id}>
          <div className="fleet-main">
            <strong>{g.name}</strong>
            <span className="muted">{g.printers.length} printer{g.printers.length === 1 ? "" : "s"} · last seen {g.online ? "now" : when(g.last_seen)}{g.version ? ` · v${g.version}` : ""}</span>
          </div>
          <span className={"pill " + (g.online ? "idle" : "offline")}>{g.online ? "online" : "offline"}</span>
          <button className="btn danger" disabled={g.printers.length > 0} title={g.printers.length ? "Move its printers first" : ""}
            onClick={async () => { if (confirm(`Remove gateway ${g.name}?`)) { try { await api.deleteGateway(g.id); load(); } catch (e) { setErr((e as Error).message); } } }}><Trash2 size={14} /> Remove</button>
        </div>
      ))}
      {!list.length && <p className="muted">No gateways yet. Printers are connected directly from this server.</p>}
      <div className="row-actions">
        <input placeholder="Gateway name (e.g. Makerspace)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Gateway name" />
        <button className="btn primary" disabled={!name.trim()} onClick={add}>Create gateway</button>
      </div>
      {err && <p className="form-error" role="alert">{err}</p>}
    </>
  );
}

// --------------------------------------------------------------------- users

function UsersTab({ me }: { me: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [form, setForm] = useState({ email: "", name: "", role: "user" });
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const load = useCallback(() => api.users().then(setUsers), []);
  useEffect(() => { load(); }, [load]);
  const guard = async (fn: () => Promise<unknown>) => { setErr(""); try { await fn(); await load(); } catch (e) { setErr((e as Error).message); } };

  return (
    <>
      <div className="row-actions">
        <button className="btn" onClick={async () => {
          setErr(""); setNote("");
          try { const r = await api.testEmail(); setNote(`Test email sent to ${r.to}. Check your inbox.`); }
          catch (e) { setErr((e as Error).message); }
        }}>Send myself a test email</button>
        <span className="muted">Verifies the SMTP settings used for sign-in codes.</span>
      </div>
      {note && <p className="ok-note" role="status">{note}</p>}
      <p className="muted">Only invited people can sign in. Use the email address Imperial lists for them; either their @imperial.ac.uk or @ic.ac.uk login is recognised.</p>
      <div className="form-grid invite">
        <input type="email" placeholder="email@imperial.ac.uk" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} aria-label="Invite email" />
        <input placeholder="Name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Invite name" />
        <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} aria-label="Invite role"><option value="user">User</option><option value="admin">Admin</option></select>
        <button className="btn primary" disabled={!form.email} onClick={() => guard(async () => { await api.invite(form); setForm({ email: "", name: "", role: "user" }); })}>Invite</button>
      </div>
      {err && <p className="form-error" role="alert">{err}</p>}
      {users.map((u) => (
        <div className="fleet-row" key={u.id}>
          <div className="fleet-main">
            <strong>{u.name || u.email}{u.id === me.id && <span className="pill">you</span>}</strong>
            <span className="muted">{u.name ? u.email + " · " : ""}last sign-in {when(u.last_login)}{u.invited_by ? ` · invited by ${u.invited_by}` : ""}</span>
          </div>
          <select value={u.role} aria-label={`Role for ${u.email}`} onChange={(e) => guard(() => api.patchUser(u.id, { role: e.target.value }))}>
            <option value="user">User</option><option value="admin">Admin</option>
          </select>
          <label className="check" title="Can confirm build plates are clear and is told when one is waiting"><input type="checkbox" checked={!!u.operator} onChange={(e) => guard(() => api.patchUser(u.id, { operator: e.target.checked }))} aria-label={`Operator ${u.email}`} /> Operator</label>
          <label className="check"><input type="checkbox" checked={u.active} onChange={(e) => {
            if (e.target.checked) { guard(() => api.patchUser(u.id, { active: true })); return; }
            if (!confirm(`Disable ${u.email}? They are signed out everywhere. Their jobs and parts are kept.`)) return;
            const to = prompt("Hand their parts to another account? Enter an email, or leave empty to keep them under this person.", "") ?? "";
            guard(() => api.patchUser(u.id, to.trim() ? { active: false, transfer_parts_to: to.trim() } : { active: false }));
          }} aria-label={`Active ${u.email}`} /> Active</label>
          <button className="icon" aria-label={`Delete ${u.email}`} disabled={u.id === me.id}
            onClick={() => confirm(`Delete ${u.email}?`) && guard(() => api.deleteUser(u.id))}><Trash2 size={16} /></button>
        </div>
      ))}
    </>
  );
}

// --------------------------------------------------------------------- pipeline

const PIPE_FIELDS: [keyof PipelineSettings, string, string][] = [
  ["cooling_margin_min", "Cooling margin (minutes)", "Added after each print before parts can be handled; used when judging pickup times."],
  ["operator_delay_min", "Wait before telling operators (minutes)", "A finished print waits this long for its owner to clear the plate."],
  ["ready_hold_min", "Hold a sliced job for its owner (minutes)", "After this a job that nobody started goes back to the pool and frees the printer."],
  ["estimate_buffer_pct", "Slack on time estimates (%)", "Slicer estimates run short; this is added when forecasting a pickup time."],
  ["max_hold_h", "Longest wait for a plate partner (hours)", "A job that agreed to share a plate waits this long at most for another part."],
  ["batch_slack_min", "Spare time before waiting stops (minutes)", "A job with a pickup time stops waiting for a partner when less than this is left."],
  ["plate_max_parts", "Most parts on a shared plate", "Jobs from different people printed together."],
  ["plate_max_h", "Longest shared plate (hours)", "Sum of the parts' estimated print times."],
];

function PipelineTab() {
  const [cfg, setCfg] = useState<PipelineSettings | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => { api.pipeline().then(setCfg); api.stats().then(setStats); }, []);
  if (!cfg) return <p className="muted">Loading…</p>;
  const ratio = (r: number | null) => (r == null ? "not enough data yet" : `${r.toFixed(2)}x (1.00 means the estimate was exact)`);
  return (
    <>
      <p className="muted">Numbers the job pool and bed-clearing rules use. Operators are chosen on the Users tab.</p>
      {PIPE_FIELDS.map(([k, label, help]) => (
        <label className="field-row" key={k}>{label}
          <input type="number" min={0} value={cfg[k]} onChange={(e) => { setCfg({ ...cfg, [k]: Number(e.target.value) }); setSaved(false); }} />
          <span className="muted">{help}</span>
        </label>
      ))}
      {err && <p className="form-error" role="alert">{err}</p>}
      <div className="row-actions">
        <button className="btn primary" onClick={async () => { setErr(""); try { setCfg(await api.savePipeline(cfg)); setSaved(true); } catch (e) { setErr((e as Error).message); } }}>Save</button>
        {saved && <span className="ok-note" role="status">Saved</span>}
      </div>
      {stats && (
        <>
          <h4>Statistics</h4>
          <p className="muted">{stats.jobs} jobs, {stats.events} recorded events.
            Prints take {ratio(stats.estimate_accuracy.sliced_median_ratio)} of the slicer estimate ({stats.estimate_accuracy.samples} finished prints).
            Median wait for a printer {stats.queue_wait_s.median == null ? "n/a" : `${Math.round(stats.queue_wait_s.median / 60)} min`}.
            Pickup times met {stats.pickup.met}, missed {stats.pickup.missed}.</p>
          <table className="audit">
            <thead><tr><th>Printer</th><th>Prints</th><th>Failed</th><th>Hours</th></tr></thead>
            <tbody>{Object.entries(stats.by_printer).map(([id, p]) => <tr key={id}><td>{p.name ?? id}</td><td>{p.finished}</td><td>{p.failed}</td><td>{(p.print_s / 3600).toFixed(1)}</td></tr>)}</tbody>
          </table>
          <table className="audit">
            <thead><tr><th>User</th><th>Jobs</th><th>Printed</th><th>Failed</th><th>Filament g</th></tr></thead>
            <tbody>{Object.entries(stats.by_user).map(([e, u]) => <tr key={e}><td>{e}</td><td>{u.jobs}</td><td>{u.finished}</td><td>{u.failed}</td><td>{u.filament_g.toFixed(0)}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </>
  );
}

// --------------------------------------------------------------------- audit

function AuditTab() {
  const [log, setLog] = useState<AuditEntry[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  useEffect(() => { api.audit().then(setLog); }, []);
  const q = new URLSearchParams();
  if (from) q.set("start", String(fromDay(from)));
  if (to) q.set("end", String(fromDay(to, true)));
  return (
    <>
    <div className="row-actions audit-export">
      <label className="plate-field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="plate-field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <a className="btn" href={`/api/admin/audit.csv?${q}`} download><Download size={14} /> Download CSV</a>
      <span className="muted small-text">{from || to ? "Only the chosen days." : "Leave the dates empty for the whole log."} The table below shows the latest 100.</span>
    </div>
    <table className="audit">
      <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
      <tbody>{log.map((a) => <tr key={a.id}><td>{when(a.at)}</td><td>{a.actor}</td><td>{a.action}</td><td>{a.detail}</td></tr>)}</tbody>
    </table>
    </>
  );
}

const textOn = (hex: string) => {
  const n = parseInt(hex.slice(1, 7), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.55 ? "#000" : "#fff";
};

// ------------------------------------------------------------------- storage

const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`);

function StorageTab() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [form, setForm] = useState({ job_files_days: 30, failed_job_days: 7, model_files_days: 30 });
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => api.storage().then((i) => { setInfo(i); setForm(i.settings); }), []);
  useEffect(() => { load(); }, [load]);
  if (!info) return <p className="muted">Loading…</p>;
  const used = 100 - (info.disk.free_percent ?? 0);

  const save = async () => { setErr(""); setMsg(""); try { await api.saveStorage(form); setMsg("Retention settings saved."); load(); } catch (e) { setErr((e as Error).message); } };
  const clean = async (dry: boolean) => {
    setErr(""); setMsg("");
    try {
      const r = await api.cleanup(dry);
      setMsg(`${dry ? "Would delete" : "Deleted"} files of ${r.jobs_cleaned} job(s) and ${r.models_cleaned} model(s), ${bytes(r.bytes_freed)}.`);
      if (!dry) load();
    } catch (e) { setErr((e as Error).message); }
  };
  const num = (k: keyof typeof form, label: string, hint: string) => (
    <label className="plate-field">{label}
      <input type="number" min={0} max={3650} value={form[k]} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} aria-label={label} />
      <span className="muted">{hint}</span>
    </label>
  );

  return (
    <>
      {info.disk.low && <p className="form-error" role="alert">Disk space is low ({bytes(info.disk.free)} free). Uploads are refused when it runs out. Lower the retention times or free space.</p>}
      <div className="meter" role="img" aria-label={`Disk ${used.toFixed(0)} percent used`}><div style={{ width: `${used}%` }} className={info.disk.low ? "bad" : ""} /></div>
      <p className="muted">Disk: {bytes(info.disk.used)} used of {bytes(info.disk.total)} ({bytes(info.disk.free)} free).
        This service: job files {bytes(info.data.jobs)}, uploaded models {bytes(info.data.models)}, database {bytes(info.data.database)}.{" "}
        {info.counts.jobs_with_files} of {info.counts.jobs} jobs still have files.</p>
      <h4>Delete files after (days, 0 = keep forever)</h4>
      <div className="form-grid">
        {num("job_files_days", "Job files (G-code, print bundles)", "counted from creation or printing")}
        {num("failed_job_days", "Failed jobs", "slicing failed")}
        {num("model_files_days", "Uploaded models", "not used for this long")}
      </div>
      <p className="muted">Only files are deleted. Job history, users, printers and the audit log are kept, so statistics are not lost.
        Cleanup runs every 6 hours{info.last_cleanup ? `; last run removed ${info.last_cleanup.jobs_cleaned} job(s) and ${info.last_cleanup.models_cleaned} model(s) (${bytes(info.last_cleanup.bytes_freed)})` : ""}.</p>
      {msg && <p className="ok-note" role="status">{msg}</p>}
      {err && <p className="form-error" role="alert">{err}</p>}
      <div className="row-actions">
        <button className="btn primary" onClick={save}>Save settings</button>
        <button className="btn" onClick={() => clean(true)}>Preview cleanup</button>
        <button className="btn danger" onClick={() => confirm("Delete all expired files now? This cannot be undone.") && clean(false)}>Run cleanup now</button>
      </div>
    </>
  );
}
