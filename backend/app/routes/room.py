"""The print room at a glance: every printer, whose print is on it, and what is next. For everyone signed in (who can clear plates
from it), and for a screen on the wall, which has no account: it shows a secret link an admin made, and can only look.

People appear as a first name and an initial, and file names are left out: enough to find your own part."""
import hmac
import secrets
import time
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException

from .. import allocator, assign, bedstate, colours, config, forecast, permissions, queue, store
from ..auth import audit, require_admin
from .common import User

router = APIRouter()
NEXT_UP = 8


def short_name(user_id: str | None, email: str | None) -> str:
    """"Nina N." from the account's name; the part before the @ when there is none."""
    words = ((store.users.get(user_id or "") or {}).get("name") or "").split()
    if not words or "@" in words[0]:
        return (email or "").split("@")[0] or "Someone"
    return words[0] + (f" {words[-1][0]}." if len(words) > 1 else "")


def _printer(p: dict[str, Any], held: dict[str, dict[str, Any]], user: dict[str, Any] | None) -> dict[str, Any]:
    st, bed = p.get("status") or {}, bedstate.get(p)
    state, busy = st.get("state") or "OFFLINE", (st.get("state") in bedstate.BUSY)
    plate = bedstate.last_plate(p["id"])
    on = [j for j in plate if j.get("phase") == "printing"] if busy else plate if "occupied" in (bed["state"], bed.get("was")) else []
    if (p.get("maintenance") or {}).get("on"):
        show = "maintenance"
    elif busy:
        show = "paused" if state == "PAUSE" else "printing"
    elif p.get("attention"):
        show = "attention"
    elif state in ("OFFLINE", "ERROR"):
        show = "offline"
    elif bed["state"] != "clear":
        show = ("failed" if any(j.get("phase") == "failed" for j in on) else "collect") if on else "check"
    elif p["id"] in held:
        show, on = "starting", [held[p["id"]]]
    else:
        show = "free"
    remaining, updated = st.get("remaining_min"), st.get("updated")
    can_clear = bed["state"] != "clear" and not busy and state != "OFFLINE" and show != "maintenance"
    return {"id": p["id"], "name": p["name"], "show": show, "who": sorted({short_name(j.get("owner_id"), j.get("owner_email")) for j in on}),
            "mine": bool(user) and any(j.get("owner_id") == user["id"] for j in on), "job_id": next((j["id"] for j in on if user and j.get("owner_id") == user["id"]), None),
            "percent": st.get("progress") if busy else None, "remaining_min": remaining if busy else None,
            "eta": updated + remaining * 60 if busy and updated and isinstance(remaining, (int, float)) else None,
            "since": bed.get("since") if can_clear else None, "bed_at": bed.get("at"),
            "can_clear": can_clear and (user is None or permissions.can(user, "plate.clear", p["id"])),
            "note": (p.get("maintenance") or {}).get("note") if show == "maintenance" else (p.get("attention") or {}).get("reason") if show == "attention"
            else held[p["id"]].get("start_blocked") if show == "starting" else None,
            "loaded": [{"material": t["type"], "colour": (t.get("color") or "#888888")[:7], "name": colours.name((t.get("color") or "#888888")[:7])} for t in assign.trays(st)]}


def overview(user: dict[str, Any] | None) -> dict[str, Any]:
    held = {j["printer_id"]: j for j in store.jobs.find(phase=["assigned", "slicing", "ready"]) if allocator._holds(j) and j.get("printer_id")}
    waiting = sorted((j for j in store.jobs.find(phase="pooled") if not j.get("batch_lead")), key=queue.sort_key)
    now = time.time()
    return {"at": now, "url": config.PUBLIC_URL, "waiting": len(waiting),
            "printers": [_printer(p, held, user) for p in store.printers.all() if p.get("enabled", True)],
            "next": [{"id": j["id"], "who": short_name(j.get("owner_id"), j.get("owner_email")), "mine": bool(user) and j.get("owner_id") == user["id"],
                      "what": colours.describe(j["filament"], j.get("colour")), "time_s": forecast.estimate_s(j)} for j in waiting[:NEXT_UP]],
            "notices": [n["text"] for n in store.notices.all() if not n.get("until") or n["until"] > now]}


@router.get("/api/room")
def room(user: dict = User):
    return overview(user)


# ------------------------------------------------------------------ the screen on the wall

@router.get("/api/screen")
def screen(x_screen_key: str = Header("")):
    key = (store.settings.get("screen") or {}).get("key") or ""
    if not key or not hmac.compare_digest(key.encode(), x_screen_key.encode()):
        raise HTTPException(404, "This screen link is no longer valid. An admin can make a new one on the Print room page.")
    return overview(None)


@router.get("/api/admin/screen")
def screen_link(admin: dict = Depends(require_admin)):
    return {"key": (store.settings.get("screen") or {}).get("key")}


@router.post("/api/admin/screen")
def new_screen_link(admin: dict = Depends(require_admin)):
    """A new secret link; any older one stops working."""
    store.settings.put("screen", {"key": secrets.token_urlsafe(24)})
    audit(admin, "screen_link", "new wall screen link")
    return screen_link(admin)


@router.delete("/api/admin/screen")
def remove_screen_link(admin: dict = Depends(require_admin)):
    store.settings.delete("screen")
    audit(admin, "screen_link", "wall screen link removed")
    return {"key": None}
