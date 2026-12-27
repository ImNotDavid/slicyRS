import { useEffect, useState } from "react";
import { api, type Room } from "../api";
import { Harry } from "./Brand";
import { RoomBoard } from "./RoomPage";

const RELOAD_MS = 6 * 3600 * 1000;       // picks up a new version of the app without anyone touching the screen

/** The print room on a wall: big, dark, read-only, no account. It says so when it has lost the server rather than showing old news. */
export default function WallScreen({ screenKey }: { screenKey: string }) {
  const [data, setData] = useState<Room | null>(null);
  const [err, setErr] = useState("");
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    const born = Date.now();
    const load = () => api.screen(screenKey).then((d) => { setData(d); setErr(""); if (Date.now() - born > RELOAD_MS) window.location.reload(); }).catch((e) => setErr((e as Error).message));
    load();
    const a = setInterval(load, 5000), b = setInterval(() => setNow(new Date()), 1000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [screenKey]);
  return (
    <main className="wall">
      <header className="wall-head"><Harry height={44} /><h1>Print room</h1><time>{now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></header>
      {err && <p className="wall-err" role="alert">{data ? `Lost contact with the server. Last updated ${new Date(data.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : err}</p>}
      {data?.notices.map((n, i) => <p key={i} className="wall-notice">{n}</p>)}
      {data && <RoomBoard data={data} />}
      {data && <footer>Taking a part off? Open <b>{data.url.replace(/^https?:\/\//, "")}</b>, go to Print room and press <b>Plate is empty</b>, so the next print can start.</footer>}
    </main>
  );
}
