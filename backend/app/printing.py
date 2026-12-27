"""Start a sliced job on its printer. Used by the Print button and by the allocator's automatic start, so both obey the same
rules (printer exists and is enabled, has a connection, plate not occupied)."""
import logging
import re
import time
from pathlib import Path
from typing import Any

from . import adapter, bedstate, jobstate, store
from .adapter import AdapterError
from .bambulan import NO_STORAGE
from .storage import JOBS, files


class PrintBlocked(Exception):
    def __init__(self, status: int, message: str, printer_fault: bool = False):
        super().__init__(message)
        self.printer_fault = printer_fault          # the printer cannot take any print until someone sees to it
        self.status, self.message = status, message


def remote_name(job: dict[str, Any]) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(job["name"]).stem).strip("._")[:40] or "part"
    return f"{stem}-{job['id'][:6]}.gcode.3mf"  # unique per job so prints never overwrite each other on the SD card


def start(job: dict[str, Any], bundle: Path, actor: dict[str, Any] | None, require_clear: bool = False) -> dict[str, Any]:
    from .auth import audit
    printer = store.printers.get(job["printer_id"])
    if not printer:
        raise PrintBlocked(409, "That printer no longer exists")
    if not printer.get("enabled", True):
        raise PrintBlocked(409, "That printer has been disabled by an admin")
    bed = bedstate.get(printer)["state"]
    if bed == "occupied" or (require_clear and bed != "clear"):
        raise PrintBlocked(409, f"The build plate on {printer['name']} has not been confirmed clear. "
                                f"Remove the previous print, then press Plate is empty on the Print room page.")
    link = adapter.get(job["printer_id"])
    if link is None:
        raise PrintBlocked(409, "This printer has no live connection (an admin must add its IP, serial and access code); "
                                "download the file and print from SD instead")
    who = actor["email"] if actor else "allocator"
    from . import plates
    from . import camera
    want_timelapse = camera.timelapse_supported(printer) and any(j.get("timelapse") for j in plates.jobs_on_plate(job))     # 2.8: recorded only when an owner asked
    before: list[str] = []
    if want_timelapse and hasattr(link, "list_timelapses"):
        try:
            before = link.list_timelapses()          # so the new video can be told apart from older ones afterwards
        except Exception:
            logging.getLogger("slicyrs").info("could not list timelapses before printing", exc_info=True)
    try:
        remote = remote_name(job)
        from . import assign
        colour = job.get("colour") if (job.get("colour") or "any") != "any" else None
        slot = assign.loaded_slot(printer.get("status") or {}, job.get("filament") or "", colour)   # the tray with this filament and colour
        started = link.send_print(bundle, remote, timelapse=want_timelapse, **({"slot": slot} if slot is not None else {}))
    except AdapterError as e:
        audit(actor, "print_failed", f"{job['name']} -> {job['printer_name']}: {e}")
        raise PrintBlocked(502, str(e), printer_fault=NO_STORAGE in str(e))
    except Exception as e:  # never leak a bare 500 for a printer problem
        logging.getLogger("slicyrs").exception("print failed")
        audit(actor, "print_failed", f"{job['name']} -> {job['printer_name']}: {type(e).__name__}")
        raise PrintBlocked(502, f"Unexpected error talking to the printer: {type(e).__name__}: {e}")
    jobstate.transition(job["id"], "printing", who, force=True, queued=True, printed=True, remote_name=remote,
                        started_at=time.time(), result=None, timelapse_wanted=want_timelapse, timelapse_before=before)
    bedstate.set_state(job["printer_id"], "occupied", "print_started", by=who)
    audit(actor, "print", f"{job['name']} -> {job['printer_name']}")
    return {"ok": True, "started": started, "file": remote}


def no_bundle_reason(job: dict[str, Any]) -> str | None:
    """Why a sliced job has nothing a printer can run, or None. The mock slicer only writes preview G-code, never a bundle."""
    if job.get("bundle"):
        return None
    if (job.get("stats") or {}).get("mock"):
        return ("This slice was made by the mock slicer, which only draws a preview and cannot be printed. "
                "Run the server with a real slicer (ORCA_BIN and ORCA_PROFILES_DIR) and slice it again.")
    return "This slice has no printable file. Slice it again."


def bundle_path(job: dict[str, Any]) -> Path:
    if (why := no_bundle_reason(job)):
        raise PrintBlocked(409, why)
    return files.path(JOBS, job["id"], job["bundle"])
