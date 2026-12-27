import type { Catalog, User, UserCan } from "../api";
import AdminSection, { type AdminTab } from "./AdminSection";
import DashboardPage from "./DashboardPage";
import MyGroupsPage from "./MyGroupsPage";

type Section = AdminTab | "dashboard" | "members";
const LIST: [string, [Section, string][]][] = [
  ["Overview", [["dashboard", "Dashboard"]]],
  ["People", [["members", "Members"], ["users", "Accounts"], ["groups", "Groups"], ["roles", "Roles"]]],
  ["Printers", [["printers", "Printers"], ["gateways", "Gateways"], ["pipeline", "Queue timing"]]],
  ["Rules", [["rules", "Terms and safety"], ["periods", "Quota period"]]],
  ["Site", [["features", "Features"], ["notifications", "Notifications"], ["storage", "Storage"], ["audit", "Audit log"]]],
];

/** Everything about running the site, in one list. Group operators only have their members, so they get no list at all. */
export default function ManagePage({ sub, can, user, catalog, onPrintersChanged, onUserChanged }: {
  sub: string | null; can: UserCan; user: User; catalog: Catalog | null; onPrintersChanged: () => void; onUserChanged: () => void;
}) {
  if (!can.admin) return <MyGroupsPage />;
  const all = LIST.flatMap(([, xs]) => xs);
  const [section, title] = all.find(([id]) => id === sub) ?? all[0];
  const open = (id: string) => { window.location.hash = "/manage/" + id; };
  return (
    <div className="manage">
      <nav className="manage-nav" aria-label="Manage">
        {LIST.map(([head, xs]) => <div key={head}><h2>{head}</h2>{xs.map(([id, label]) => (
          <button key={id} className={"folder" + (id === section ? " on" : "")} aria-current={id === section ? "page" : undefined} onClick={() => open(id)}>{label}</button>))}</div>)}
      </nav>
      <select className="manage-pick" aria-label="Manage" value={section} onChange={(e) => open(e.target.value)}>
        {LIST.map(([head, xs]) => <optgroup key={head} label={head}>{xs.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</optgroup>)}
      </select>
      <div className="manage-body">
        <h2 className="manage-title">{title}</h2>
        {section === "dashboard" ? <DashboardPage catalog={catalog} /> : section === "members" ? <MyGroupsPage />
          : catalog ? <AdminSection key={section} section={section} catalog={catalog} me={user} onPrintersChanged={onPrintersChanged} onUserChanged={onUserChanged} /> : <p className="muted">Loading…</p>}
      </div>
    </div>
  );
}
