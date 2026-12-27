import { useCallback, useEffect, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { BarChart3, Bell, Box, Users, BadgeCheck, CircleDot, ClipboardList, Columns3, Home, LayoutGrid, ListChecks, LogOut, MoreHorizontal, Package, Moon, PanelLeft, Printer as PrinterIcon, ShieldCheck, Sun, SunMoon } from "lucide-react";
import { api, type Catalog, type Job, type JobPage as JobPageData, type Printer, type User, type UserCan } from "./api";
import JobPage from "./components/JobPage";
import RoomPage from "./components/RoomPage";
import HomePage from "./components/HomePage";
import PartsPage from "./components/PartsPage";
import DashboardPage from "./components/DashboardPage";
import MyGroupsPage from "./components/MyGroupsPage";
import AccountGroups from "./components/AccountGroups";
import ApprovalsPage from "./components/ApprovalsPage";
import App from "./App";
import { poll } from "./poll";
import { Harry, Lettermark } from "./components/Brand";
import NotifyPrefs from "./components/NotifyPrefs";
import ErrorBoundary from "./components/ErrorBoundary";
import JobsGrid from "./components/JobsGrid";
import AdminModal from "./components/AdminModal";

const PHONE_TABS = 4;      // owner decision: on a phone, four tabs plus More
type Page = "home" | "workspace" | "room" | "jobs" | "parts" | "groups" | "approvals" | "alljobs" | "job" | "dashboard" | "admin";
type Theme = "auto" | "light" | "dark";
const TITLES: Record<Page, string> = { home: "Home", workspace: "Workspace", room: "Print room", jobs: "My jobs", parts: "My parts", groups: "My groups", approvals: "Approvals", alljobs: "All jobs", job: "Job", dashboard: "Dashboard", admin: "Admin" };
const HASH: Record<Page, string> = { home: "home", workspace: "workspace", room: "room", jobs: "jobs", parts: "parts", groups: "groups", approvals: "approvals", alljobs: "all-jobs", job: "jobs", dashboard: "dashboard", admin: "admin" };

// pages only some people have: Fleet for operators and admins, Admin for admins
// pages only some people have (3.0: from the person's rights in their groups)
const allowed = (p: Page, can: UserCan) => (p === "admin" || p === "dashboard" ? can.admin : p === "alljobs" ? can.all_jobs
  : p === "groups" ? can.manage_groups.length > 0 : p === "approvals" ? !!can.approve : true);
// routes: #/workspace, #/room, #/room/spools, #/jobs, #/jobs/<id>, #/all-jobs, #/admin; `sub` is what follows the page
// Fleet, Queue and Filament became the Print room; their links are in emails already sent
const MOVED: Record<string, [string, string | null]> = { fleet: ["room", null], queue: ["room", null], filament: ["room", "spools"] };
const readRoute = (can: UserCan): { page: Page; sub: string | null } => {
  const parts = window.location.hash.replace(/^#\/?/, "").split("/");
  const [head, id] = MOVED[parts[0]] ?? parts;
  if ((head === "jobs" || head === "job") && id)      // "job" was used in older emails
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
    if ((page === "admin" || page === "job" || page === "jobs" || page === "alljobs") && !catalog) api.catalog().then(setCatalog).catch(() => {});
    if (page === "room" && can.filament && !catalog) api.catalog().then(setCatalog).catch(() => {});
    if (page !== "admin" && !(page === "room" && (can.fleet || can.filament))) return;
    return poll(refreshPrinters, 5000);
  }, [page, catalog, refreshPrinters]);

  const go = (p: Page) => { window.location.hash = "/" + HASH[p]; };
  const openJobPage = (id: string) => { window.location.hash = "/jobs/" + id; };
  // staff pages carry the yellow staff marker so nobody mistakes them for something every member has
  const items: { id: Page; icon: typeof Box; staff?: string }[] = [
    { id: "home", icon: Home }, { id: "workspace", icon: Box }, { id: "room", icon: LayoutGrid }, { id: "jobs", icon: ListChecks }, { id: "parts", icon: Package },
    ...(can.manage_groups.length ? [{ id: "groups" as Page, icon: Users, staff: "Group operators" }] : []),
    ...(can.approve ? [{ id: "approvals" as Page, icon: BadgeCheck, staff: "Group operators" }] : []),
    ...(can.all_jobs ? [{ id: "alljobs" as Page, icon: ClipboardList, staff: "Operators and admins only" }] : []),
    ...(isAdmin ? [{ id: "dashboard" as Page, icon: BarChart3, staff: "Admins only" }] : []),
    ...(isAdmin ? [{ id: "admin" as Page, icon: ShieldCheck, staff: "Admins only" }] : []),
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
                title={staff ? `${TITLES[id]} (${staff.toLowerCase()})` : TITLES[id]} onClick={() => go(id)}>
                <Icon size={18} strokeWidth={2} /><span>{TITLES[id]}</span>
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
                    <Menu.Item key={id} className={"menu-item" + (staff ? " staff-item" : "")} onSelect={() => go(id)}><Icon size={16} /> {TITLES[id]}</Menu.Item>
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
          {page !== "job" && <header className="page-head"><h1>{TITLES[page]}</h1>{staffNote ? <span className="staff-tag">{staffNote}</span> : <span className="hatch-chip wide" aria-hidden="true" />}</header>}
          {page === "jobs" && <JobsGrid scope="mine" catalog={catalog} onOpen={openJobPage} />}
          {page === "room" && <RoomPage can={can} tab={route.sub} catalog={catalog} printers={printers} onPrintersChanged={refreshPrinters} onOpenJob={openJobPage} />}
          {page === "groups" && can.manage_groups.length > 0 && <MyGroupsPage />}
          {page === "approvals" && can.approve && <ApprovalsPage onOpenJob={openJobPage} />}
          {page === "dashboard" && isAdmin && <DashboardPage catalog={catalog} />}
          {page === "home" && <HomePage user={user} go={(p) => go(p)} onOpenJob={openJobPage} />}
          {page === "parts" && <PartsPage onUse={(id, add) => setPartRequest({ id, add })} onOpenJob={openJobPage} />}
          {page === "alljobs" && can.all_jobs && <JobsGrid scope="all" catalog={catalog} onOpen={openJobPage} />}
          {page === "job" && route.sub && <JobPage id={route.sub} catalog={catalog} onBack={() => window.history.back()} onReuse={setReuseRequest} />}
          {page === "admin" && isAdmin && (catalog ? <AdminModal inline catalog={catalog} me={user} onPrintersChanged={refreshPrinters} /> : <p className="muted">Loading…</p>)}
        </main>
      )}
    </div>
  );
}
