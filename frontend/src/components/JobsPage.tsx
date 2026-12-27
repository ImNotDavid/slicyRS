import type { Catalog, UserCan } from "../api";
import ApprovalsPage from "./ApprovalsPage";
import JobsGrid from "./JobsGrid";

/** A person's own prints; staff also have everyone's, and the ones waiting for their approval, as tabs. */
export default function JobsPage({ sub, can, waiting, catalog, onOpen, onDecided }: {
  sub: string | null; can: UserCan; waiting: number; catalog: Catalog | null; onOpen: (id: string) => void; onDecided: () => void;
}) {
  const tabs: [string, string][] = [["", "Mine"], ...(can.all_jobs ? [["all", "Everyone"] as [string, string]] : []), ...(can.approve ? [["approvals", "Needs approval"] as [string, string]] : [])];
  const tab = tabs.some(([id]) => id === sub) ? sub : "";
  return (
    <>
      {tabs.length > 1 && (
        <div className="seg room-tabs jobs-tabs" role="tablist" aria-label="Jobs">
          {tabs.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => { window.location.hash = "/jobs" + (id && "/" + id); }}>
            {label}{id === "approvals" && waiting > 0 && <span className="count">{waiting}</span>}</button>)}
        </div>
      )}
      {tab === "approvals" ? <ApprovalsPage onOpenJob={onOpen} onDecided={onDecided} /> : <JobsGrid key={tab} scope={tab === "all" ? "all" : "mine"} catalog={catalog} onOpen={onOpen} />}
    </>
  );
}
