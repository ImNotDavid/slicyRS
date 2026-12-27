import { useCallback, useEffect, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Bell, Box, Home, LayoutGrid, ListChecks, LogOut, Moon, MoreHorizontal, Package, PanelLeft, ShieldCheck, Users, Sun, SunMoon } from "lucide-react";
import { api, type Catalog, type Job, type JobPage as JobPageData, type Printer, type User, type UserCan } from "./api";
import JobPage from "./components/JobPage";
import RoomPage from "./components/RoomPage";
import JobsPage from "./components/JobsPage";
import ManagePage from "./components/ManagePage";
import HomePage from "./components/HomePage";
import PartsPage from "./components/PartsPage";
import AccountGroups from "./components/AccountGroups";
import App from "./App";
import { poll } from "./poll";
import { Harry, Lettermark } from "./components/Brand";
import NotifyPrefs from "./components/NotifyPrefs";
import ErrorBoundary from "./components/ErrorBoundary";

const PHONE_TABS = 4;      // owner decision: on a phone, four tabs plus More
type Page = "home" | "workspace" | "room" | "jobs" | "parts" | "job" | "manage";
type Theme = "auto" | "light" | "dark";
const TITLES: Record<Page, string> = { home: "Home", workspace: "Workspace", room: "Print room", jobs: "My jobs", parts: "My parts", job: "Job", manage: "Manage" };
const HASH: Record<Page, string> = { home: "home", workspace: "workspace", room: "room", jobs: "jobs", parts: "parts", job: "jobs", manage: "manage" };

// pages only some people have (3.0: from the person's rights in their groups)
const allowed = (p: Page, can: UserCan) => p !== "manage" || can.admin || can.manage_groups.length > 0;
// routes: #/workspace, #/room, #/room/spools, #/jobs, #/jobs/all, #/jobs/approvals, #/jobs/<id>, #/manage/<section>; `sub` is what follows the page
const JOB_TABS = ["all", "approvals"];
// pages that moved: their links are in emails already sent, and in people's bookmarks
const MOVED: Record<string, [string, string | null]> = { fleet: ["room", null], queue: ["room", null], filament: ["room", "spools"], "all-jobs": ["jobs", "all"], approvals: ["jobs", "approvals"],
  groups: ["manage", "members"], dashboard: ["manage", "dashboard"], admin: ["manage", "printers"] };
const readRoute = (can: UserCan): { page: Page; sub: string | null } => {
  const parts = window.location.hash.replace(/^#\/?/, "").split("/");
  const [head, id] = MOVED[parts[0]] ?? parts;
  if ((head === "jobs" || head === "job") && id && !JOB_TABS.includes(id))      // "job" was used in older emails
    return { page: "job", sub: id };
  const p = (Object.keys(HASH) as Page[]).find((k) => HASH[k] === head && k !== "job");
  return { page: p && allowed(p, can) ? p : "home", sub: id ?? null };     // owner decision (2.18): everyone lands on Home
};
const storedTheme = (): Theme => { try { return (localStorage.getItem("theme") as Theme) || "auto"; } catch { return "auto"; } };

/** Pages with a left menu (a bottom tab bar on phones). The workspace stays mounted so a plate in progress survives a look at Jobs. */
export default function Shell({ user, onSignOut, onUserChanged }: { user: User; onSignOut: () => void; onUserChanged: () => void }) {
  const isAdmin = user.role === "admin";
  const can: UserCan = user.can ?? { all_jobs: !!user.operator || isAdmin, queue: !!user.operator || isAdmin, filament: !!user.operator || isAdmin,
    fleet: !!user.operator || isAdmin, manage_groups: [], admin: isAdmin };
  const [route, setRoute] = useState(() => readRoute(can));
  const [groupsOpen, setGroupsOpen] = useState(false);
  const page = route.page;
  const [reuseRequest, setReuseRequest] = useState<JobPageData | null>(null);
  const [partRequest, setPartRequest] = useState<{ id: string; add: boolean } | null>(null);
  const [wide, setWide] = useState(false);                   // the workspace menu is an icon strip unless expanded
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [printers, setPrinters] = useState<Printer[]>([]);

  useEffect(() => {
    const onHash = () => setRoute(readRoute(can));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [JSON.stringify(can)]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", theme);
    try { localStorage.setItem("theme", theme); } catch { /* private window: the choice just is not remembered */ }
  }, [theme]);

  const refreshPrinters = useCallback(() => api.printers().then(setPrinters).catch(() => {}), []);
  useEffect(() => {
    if ((page === "manage" || page === "job" || page === "jobs") && !catalog) api.catalog().then(setCatalog).catch(() => {});
    if (page === "room" && can.filament && !catalog) api.catalog().then(setCatalog).catch(() => {});
    if (!(page === "manage" && can.admin) && !(page === "room" && (can.fleet || can.filament))) return;
    return poll(refreshPrinters, 5000);
  }, [page, catalog, refreshPrinters]);

  // prints waiting for this person's approval: counted on the menu, so they are seen from any page
  const [waiting, setWaiting] = useState(0);
  const refreshWaiting = useCallback(() => { api.approvals().then((a) => setWaiting(a.length)).catch(() => {}); }, []);
  useEffect(() => { if (can.approve) return poll(refreshWaiting, 30000); setWaiting(0); }, [can.approve, refreshWaiting]);

  const staffJobs = can.all_jobs || !!can.approve;
  const titleOf = (p: Page) => (p === "jobs" && staffJobs ? "Jobs" : p === "manage" && !can.admin ? "Members" : TITLES[p]);
  const go = (p: Page, sub?: string) => { window.location.hash = "/" + HASH[p] + (sub ? "/" + sub : ""); };
  const openJobPage = (id: string) => { window.location.hash = "/jobs/" + id; };
  // staff pages carry the yellow staff marker so nobody mistakes them for something every member has
  const items: { id: Page; icon: typeof Box; staff?: string }[] = [
    { id: "home", icon: Home }, { id: "workspace", icon: Box }, { id: "room", icon: LayoutGrid }, { id: "jobs", icon: ListChecks }, { id: "parts", icon: Package },
    ...(allowed("manage", can) ? [{ id: "manage" as Page, icon: isAdmin ? ShieldCheck : Users, staff: isAdmin ? "Admins only" : "Group operators" }] : []),
  ];
  const staffNote = items.find((i) => i.id === page)?.staff;
  const compact = page === "workspace" && !wide;
  const initials = (user.name || user.email).split(/[\s.@]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  const nextTheme: Theme = theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";
  const ThemeIcon = theme === "auto" ? SunMoon : theme === "light" ? Sun : Moon;

  return (
    <div className={"shell" + (compact ? " compact" : "")}>
      <aside className="sidebar">
        <div className="brand"><Harry height={28} className="brand-harry" /><div className="brand-text"><span className="mark">slicy<b>RS</b></span><Lettermark height={14} className="brand-letters" /></div></div>
        <nav aria-label="Main">
          {items.map(({ id, icon: Icon, staff }, i) => (
            <div key={id} className={"nav-wrap" + (i >= PHONE_TABS ? " overflow" : "")}>
              {staff && !items[i - 1]?.staff && <div className="staff-rule" aria-hidden="true"><span>Staff</span></div>}
              <button className={"nav" + (page === id || (page === "job" && id === "jobs") ? " on" : "") + (staff ? " staff" : "")} aria-current={page === id ? "page" : undefined}
                title={staff ? `${titleOf(id)} (${staff.toLowerCase()})` : titleOf(id)} onClick={() => go(id)}>
                <Icon size={18} strokeWidth={2} /><span>{titleOf(id)}</span>{id === "jobs" && waiting > 0 && <em className="count" aria-label={`${waiting} waiting for your approval`}>{waiting}</em>}
              </button>
            </div>
          ))}
          {items.length > PHONE_TABS && (            /* phones: the first four pages are tabs, the rest live under More */
            <Menu.Root>
              <Menu.Trigger className={"nav more" + (items.slice(PHONE_TABS).some((it) => it.id === page) ? " on" : "")} aria-label="More pages">
                <MoreHorizontal size={18} /><span>More</span>
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content className="acct-menu" side="top" align="end" sideOffset={8}>
                  {items.slice(PHONE_TABS).map(({ id, icon: Icon, staff }) => (
                    <Menu.Item key={id} className={"menu-item" + (staff ? " staff-item" : "")} onSelect={() => go(id)}><Icon size={16} /> {titleOf(id)}</Menu.Item>
                  ))}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          )}
        </nav>
        <div className="side-foot">
          <div className="hatch-strip" aria-hidden="true" />
          {page === "workspace" && <button className="nav expand" title={wide ? "Collapse menu" : "Expand menu"} aria-label={wide ? "Collapse menu" : "Expand menu"} onClick={() => setWide(!wide)}><PanelLeft size={18} /></button>}
          <button className="nav theme" title={`Theme: ${theme}. Click for ${nextTheme}`} aria-label={`Theme: ${theme}`} onClick={() => setTheme(nextTheme)}><ThemeIcon size={18} /><span>Theme: {theme}</span></button>
          <Menu.Root>
            <Menu.Trigger className="who-box" aria-label="Account menu">
              <span className="av">{initials}</span>
              <span className="who-text"><b>{user.name || user.email}</b><i>{isAdmin ? "Admin" : user.operator ? "Operator" : "Member"}</i></span>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content className="acct-menu" side="top" align="start" sideOffset={8}>
                <div className="menu-head"><strong>{user.name || user.email}</strong><span className="muted">{user.email}</span></div>
                <Menu.Item className="menu-item" onSelect={() => setGroupsOpen(true)}><Users size={16} /> My groups</Menu.Item>
                <Menu.Item className="menu-item" onSelect={() => setPrefsOpen(true)}><Bell size={16} /> Notifications</Menu.Item>
                <Menu.Item className="menu-item phone-only" onSelect={() => setTheme(nextTheme)}><ThemeIcon size={16} /> Theme: {theme}</Menu.Item>
                <Menu.Item className="menu-item" onSelect={onSignOut}><LogOut size={16} /> Sign out</Menu.Item>
                <Menu.Item className="menu-item" onSelect={async () => { await api.logoutAll().catch(() => {}); onSignOut(); }}><LogOut size={16} /> Sign out all devices</Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </aside>

      <NotifyPrefs open={prefsOpen} onOpenChange={setPrefsOpen} />
      <AccountGroups user={user} open={groupsOpen} onOpenChange={setGroupsOpen} onChanged={onUserChanged} />
      <div className="page" hidden={page !== "workspace"}>
        <ErrorBoundary what="The workspace"><App user={user} active={page === "workspace"} onSubmitted={openJobPage}
          reuseRequest={reuseRequest} onReused={() => { setReuseRequest(null); go("workspace"); }}
          partRequest={partRequest} onPartLoaded={() => { setPartRequest(null); go("workspace"); }} /></ErrorBoundary>
      </div>
      {page !== "workspace" && (
        <main className="page">
          {page !== "job" && <header className="page-head"><h1>{titleOf(page)}</h1>{staffNote ? <span className="staff-tag">{staffNote}</span> : <span className="hatch-chip wide" aria-hidden="true" />}</header>}
          {page === "jobs" && <JobsPage sub={route.sub} can={can} waiting={waiting} catalog={catalog} onOpen={openJobPage} onDecided={refreshWaiting} />}
          {page === "room" && <RoomPage can={can} tab={route.sub} catalog={catalog} printers={printers} onPrintersChanged={refreshPrinters} onOpenJob={openJobPage} />}
          {page === "home" && <HomePage user={user} go={go} onOpenJob={openJobPage} />}
          {page === "parts" && <PartsPage onUse={(id, add) => setPartRequest({ id, add })} onOpenJob={openJobPage} />}
          {page === "job" && route.sub && <JobPage id={route.sub} catalog={catalog} onBack={() => window.history.back()} onReuse={setReuseRequest} />}
          {page === "manage" && <ManagePage sub={route.sub} can={can} user={user} catalog={catalog} onPrintersChanged={refreshPrinters} onUserChanged={onUserChanged} />}
        </main>
      )}
    </div>
  );
}
