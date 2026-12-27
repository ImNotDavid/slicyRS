"""Bambu Lab LAN-mode connector: MQTT (status) + implicit FTPS (file upload).

This module has no dependency on the server's database. It runs inside the server (wired up by `bambu.py`) and inside a
remote printer gateway (`gateway_agent.py`). It needs the printer's IP, serial and LAN access code, and must be able to
reach the printer on the network.
"""
import ftplib
import ipaddress
import json
import logging
import socket
import ssl
import threading
import time
from pathlib import Path
from typing import Any, Callable

import paho.mqtt.client as mqtt

from .adapter import AdapterError
from .catalog import AMS_TYPE_ALIASES, BED_TYPES, DEFAULT_BED_TYPE

log = logging.getLogger("bambu")


class _ImplicitFTPS(ftplib.FTP_TLS):
    """Bambu printers speak implicit FTPS on port 990. With `reuse_session` the data connection continues the control connection's
    TLS session, on TLS 1.2 (where that works reliably): the P2S's file server is one of those that ask for it."""

    def __init__(self, reuse_session: bool = False):
        super().__init__()
        self.reuse_session = reuse_session

    def ntransfercmd(self, cmd, rest=None):
        if not self.reuse_session:
            return super().ntransfercmd(cmd, rest)
        conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            conn = self.tls.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
        return conn, size

    def connect(self, host="", port=0, timeout=-999, source_address=None):
        if host:
            self.host = host
        if port:
            self.port = port
        if timeout != -999:
            self.timeout = timeout
        self.sock = self._wrap(self.host, self.port, self.timeout)
        self.af = self.sock.family
        self.file = self.sock.makefile("r", encoding=self.encoding)
        self.welcome = self.getresp()
        return self.welcome

    def _wrap(self, host, port, timeout):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        if self.reuse_session:
            ctx.minimum_version = ctx.maximum_version = ssl.TLSVersion.TLSv1_2
        self.tls = ctx
        return ctx.wrap_socket(socket.create_connection((host, port), timeout), server_hostname=host)


class LanLink:
    """One printer's LAN connection. Knows nothing of the server's database: status and settings come in through callbacks, so
    the same class runs inside the server and inside a remote gateway."""

    def __init__(self, printer: dict[str, Any], code: str, on_status: Callable[[str, dict[str, Any]], None],
                 status_of: Callable[[], dict[str, Any]], bed_type_of: Callable[[], str | None]):
        self.on_status, self.status_of, self.bed_type_of = on_status, status_of, bed_type_of
        self.id = printer["id"]
        self.host = printer["host"]
        self.port = int(printer.get("port") or 8883)
        self.ftp_port = int(printer.get("ftp_port") or 990)  # fixed on real printers; overridable for tests
        self.serial = printer["serial"]
        self.code = code or ""
        self.model = printer.get("model")
        self._full_at = time.monotonic()        # when the whole status was last asked for
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"slicyrs-{self.id}")
        self.client.username_pw_set("bblp", self.code)
        self.client.tls_set(cert_reqs=ssl.CERT_NONE)
        self.client.tls_insecure_set(True)
        self.client.on_connect = self._on_connect
        self.client.on_message = self._on_message
        self.client.on_disconnect = self._on_disconnect

    def start(self) -> None:
        self.client.connect_async(self.host, self.port, keepalive=30)
        self.client.loop_start()

    def stop(self) -> None:
        self.client.loop_stop()
        self.client.disconnect()

    def _on_connect(self, client, userdata, flags, rc, props=None):
        if rc != 0 and getattr(rc, "is_failure", False):
            self.on_status(self.id, {"state": "OFFLINE", "error": f"MQTT refused: {rc}"})
            return
        self.on_status(self.id, {"error": None})
        client.subscribe(f"device/{self.serial}/report")
        self.request_full_status()

    def _on_disconnect(self, client, userdata, flags, rc, props=None):
        self.on_status(self.id, {"state": "OFFLINE"})

    def request_full_status(self) -> None:
        self._full_at = time.monotonic()
        self.client.publish(f"device/{self.serial}/request",
                            json.dumps({"pushing": {"sequence_id": "0", "command": "pushall"}}))

    def _on_message(self, client, userdata, msg):
        # reports carry only what changed, so a lost one (say, the end of "preparing") would otherwise stay wrong for ever
        if time.monotonic() - self._full_at >= FULL_STATUS_S:
            self.request_full_status()
        try:
            report = json.loads(msg.payload).get("print")
        except ValueError:
            return
        if not report:
            return
        update: dict[str, Any] = {}
        if "gcode_state" in report:
            update["state"] = report["gcode_state"]
        if "mc_percent" in report:
            update["progress"] = report["mc_percent"]
        if "mc_remaining_time" in report:
            update["remaining_min"] = report["mc_remaining_time"]
        if "nozzle_temper" in report:
            update["nozzle_c"] = report["nozzle_temper"]
        if "bed_temper" in report:
            update["bed_c"] = report["bed_temper"]
        if report.get("nozzle_diameter"):
            try:
                update["nozzle_mm"] = round(float(report["nozzle_diameter"]), 2)
            except (TypeError, ValueError):
                pass
        if "hms" in report:
            update["hms"] = report["hms"]
        for light in report.get("lights_report") or []:      # the printer says whether its light is on
            if light.get("node") == "chamber_light":
                update["light"] = light.get("mode")
        for src, dst in (("print_error", "print_error"), ("layer_num", "layer_num"),
                         ("total_layer_num", "total_layer_num"), ("subtask_name", "subtask_name")):
            if src in report:
                update[dst] = report[src]
        update.update(self._filament(report))
        if update:
            self.on_status(self.id, update)

    def _filament(self, report: dict[str, Any]) -> dict[str, Any]:
        """What is loaded, from a full report or one that carries only what changed (`msg` 1): a change is laid over what was known,
        so a new colour or weight does not make the rest of the tray disappear."""
        out: dict[str, Any] = {}
        ams, delta = report.get("ams"), report.get("msg") == 1
        if isinstance(ams, dict) and isinstance(ams.get("ams"), list):
            self._units = _merge_units(getattr(self, "_units", {}), ams, delta)
            out["ams"] = [_parse_tray(t, _slot(u, i)) for u, trays in sorted(self._units.items()) for i, t in sorted(trays.items())]
        # the external spool holder: `vir_slot` (a list) on the P2S, X2 and H2 families, `vt_tray` on the older ones
        vir, holder = report.get("vir_slot"), None
        if isinstance(vir, list):
            slots = [t for t in vir if isinstance(t, dict)]
            holder = next((t for t in slots if t.get("tray_type")), slots[0] if slots else None)
            self._has_vir_slot = bool(slots) or getattr(self, "_has_vir_slot", False)
        elif isinstance(report.get("vt_tray"), dict) and not getattr(self, "_has_vir_slot", False):
            holder = report["vt_tray"]
        if holder is not None:
            known = getattr(self, "_holder", {}) if delta and "tray_type" not in holder else {}
            self._holder = {**known, **holder}
            out["spool"] = _parse_tray(self._holder, EXTERNAL_SLOT)
        return out

    def send_print(self, local_path: Path, remote_name: str, plate: str = "Metadata/plate_1.gcode", timelapse: bool = False,
                   slot: int | None = None) -> bool:
        """Upload a sliced .gcode.3mf over FTPS, then start it over MQTT. Returns True once the printer reports it started.
        `slot` is the AMS slot holding the job's filament and colour (EXTERNAL_SLOT: the external spool); None keeps the old
        behaviour (the first AMS slot, or the external spool on a printer without an AMS).

        Raises PrinterError with a user-readable message on any failure.
        """
        if not self.client.is_connected():
            raise PrinterError("The server is not connected to this printer's MQTT service (check IP, serial and access code)")
        state = self.status_of().get("state", "OFFLINE")
        if state in BUSY_STATES:
            raise PrinterError(f"The printer is busy ({state.lower()}); wait for it to finish")
        self._upload(local_path, remote_name)
        ams = self.status_of().get("ams") or []
        bed = BED_TYPES.get(self.bed_type_of() or DEFAULT_BED_TYPE, "textured_plate")
        use_ams = bool(ams) and slot != EXTERNAL_SLOT  # printers without an AMS (e.g. A1 mini) print from the external spool
        cmd = {"print": {
            "sequence_id": "0", "command": "project_file", "param": plate,
            "project_id": "0", "profile_id": "0", "task_id": "0", "subtask_id": "0",
            "subtask_name": remote_name.removesuffix(".gcode.3mf"), "url": f"file:///sdcard/{remote_name}",
            "md5": _plate_md5(local_path, plate),
            "timelapse": bool(timelapse), "bed_leveling": True, "flow_cali": True, "vibration_cali": True,
            "layer_inspect": True, "use_ams": use_ams, "bed_type": bed,
        }}
        if use_ams:
            cmd["print"]["ams_mapping"] = [slot if slot is not None and any(t["slot"] == slot for t in ams) else ams[0]["slot"]]
        if self.model in NEW_START_COMMAND:
            # as Bambu Studio and the community clients start a print there: the path on the USB drive, ids that differ from the last
            # job's, the tray in both forms (the external spool is -1 in the short one), and no vibration calibration
            chosen = cmd["print"]["ams_mapping"][0] if use_ams else EXTERNAL_SLOT
            job_id = str(int(time.time() * 1000) % 2_147_483_647 or 1)
            cmd["print"].update(url=f"ftp://{remote_name}", file=remote_name, vibration_cali=False, project_id=job_id, subtask_id=job_id, task_id=job_id,
                                ams_mapping=[chosen if use_ams else -1],
                                ams_mapping2=[{"ams_id": 255, "slot_id": 0} if not use_ams else {"ams_id": chosen, "slot_id": 0} if chosen >= 128
                                              else {"ams_id": chosen // 4, "slot_id": chosen % 4}])
        known_hms = {_hms_key(e) for e in self.status_of().get("hms", [])}
        info = self.client.publish(f"device/{self.serial}/request", json.dumps(cmd), qos=1)
        try:
            info.wait_for_publish(timeout=10)
        except (ValueError, RuntimeError) as e:
            raise PrinterError(f"The file was uploaded but the start command could not be sent: {e}")
        deadline = time.time() + START_WAIT_S
        on_card = f"The file was uploaded to the printer's SD card as '{remote_name}'; you can start it from the printer's screen."
        while time.time() < deadline:
            st = self.status_of()
            if st.get("state") in ("PREPARE", "RUNNING"):
                return True
            for e in st.get("hms", []):
                if _hms_key(e) in known_hms:
                    continue
                code = _hms_code(e)
                if code == AUTH_REJECTED:
                    raise PrinterError(f"The printer rejected the start command (HMS {code.replace('_', '-')}: command verification failed). "
                                       f"Newer Bambu firmware only accepts print commands from authorized software unless Developer Mode is on "
                                       f"(printer screen: Settings > Network > LAN Only Mode, then Developer Mode). {on_card}")
                raise PrinterError(f"The printer reported HMS error {code.replace('_', '-')} when asked to start. {on_card}")
            time.sleep(0.5)
        return False

    def light(self, on: bool) -> None:
        """Switch the printer's light (the "chamber light" node, which is the work light on an A1). Raises PrinterError."""
        if not self.client.is_connected():
            raise PrinterError("The server is not connected to this printer's MQTT service")
        cmd = {"system": {"sequence_id": "0", "command": "ledctrl", "led_node": "chamber_light", "led_mode": "on" if on else "off",
                          "led_on_time": 500, "led_off_time": 500, "loop_times": 0, "interval_time": 0}}
        info = self.client.publish(f"device/{self.serial}/request", json.dumps(cmd), qos=1)
        try:
            info.wait_for_publish(timeout=10)
        except (ValueError, RuntimeError) as e:
            raise PrinterError(f"The light command could not be sent: {e}")

    def snapshot(self) -> bytes:
        """One picture from the printer's camera (A1 and P1 families). Raises camera.CameraError."""
        from .camera import snapshot
        return snapshot(self.host, self.code)

    # what the printer reports once each command has taken effect
    CONTROL_DONE = {"pause": {"PAUSE"}, "resume": {"RUNNING", "PREPARE"}, "stop": {"FAILED", "IDLE", "FINISH"}}

    def control(self, action: str, wait_s: float = 12.0) -> bool:
        """Pause, resume or stop the current print (2.4). True once the printer reports the new state; False if it has not
        yet (the command was sent). Raises PrinterError if the command cannot be sent."""
        if action not in self.CONTROL_DONE:
            raise ValueError(f"Unknown printer command {action}")
        if not self.client.is_connected():
            raise PrinterError("The server is not connected to this printer's MQTT service (check IP, serial and access code)")
        cmd = {"print": {"sequence_id": "0", "command": action, "param": ""}}
        info = self.client.publish(f"device/{self.serial}/request", json.dumps(cmd), qos=1)
        try:
            info.wait_for_publish(timeout=10)
        except (ValueError, RuntimeError) as e:
            raise PrinterError(f"The {action} command could not be sent to the printer: {e}")
        deadline = time.time() + wait_s
        while time.time() < deadline:
            if self.status_of().get("state") in self.CONTROL_DONE[action]:
                return True
            time.sleep(0.5)
        return False

    TIMELAPSE_DIR = "/timelapse"

    def _ftp(self) -> "_ImplicitFTPS":
        ftp = _ImplicitFTPS(self.model in REUSE_TLS_SESSION)
        ftp.connect(self.host, self.ftp_port, timeout=30)
        ftp.login("bblp", self.code)
        ftp.prot_p()
        ftp.voidcmd("TYPE I")
        return ftp

    def list_timelapses(self) -> list[str]:
        """Paths of the timelapse videos on the SD card (2.8). An empty list when the folder does not exist yet."""
        ftp = self._ftp()
        try:
            try:
                names = ftp.nlst(self.TIMELAPSE_DIR)
            except ftplib.error_perm:
                return []
            out = []
            for n in names:
                base = n.rsplit("/", 1)[-1]
                if base.lower().endswith((".mp4", ".avi")):
                    out.append(f"{self.TIMELAPSE_DIR}/{base}")
            return sorted(out)
        finally:
            try:
                ftp.quit()
            except Exception:
                ftp.close()

    def timelapse_size(self, path: str) -> int | None:
        ftp = self._ftp()
        try:
            return ftp.size(path)
        except (ftplib.Error, OSError, EOFError):
            return None
        finally:
            try:
                ftp.quit()
            except Exception:
                ftp.close()

    def fetch_timelapse(self, path: str, dest: Path, delete: bool = True) -> int:
        """Copy one timelapse off the SD card to `dest`, then delete it from the card (owner decision). Returns its size."""
        ftp = self._ftp()
        try:
            try:
                size = ftp.size(path)
            except (ftplib.Error, OSError, EOFError):
                size = None
            with open(dest, "wb") as fh:
                ftp.retrbinary(f"RETR {path}", fh.write)
            got = dest.stat().st_size
            if size is not None and got != size:
                raise PrinterError(f"The timelapse copy is incomplete ({got} of {size} bytes)")
            if delete:
                ftp.delete(path)
            return got
        except ftplib.error_perm as e:
            raise PrinterError(f"The printer refused the timelapse: {e}")
        finally:
            try:
                ftp.quit()
            except Exception:
                ftp.close()

    def _upload(self, local_path: Path, remote_name: str) -> None:
        size = local_path.stat().st_size
        ftp = _ImplicitFTPS(self.model in REUSE_TLS_SESSION)
        try:
            ftp.connect(self.host, self.ftp_port, timeout=30)
            ftp.login("bblp", self.code)
            ftp.prot_p()
            ftp.voidcmd("TYPE I")
            conn = ftp.transfercmd(f"STOR {remote_name}")
            try:
                with open(local_path, "rb") as fh:
                    while chunk := fh.read(64 * 1024):
                        conn.sendall(chunk)
                # End the TLS session properly before closing, as ftplib's own storbinary does. Closing an encrypted
                # socket with unread incoming data (TLS 1.3 session tickets) makes Linux reset the connection, which
                # discards the last chunks of the file on the receiving side.
                if isinstance(conn, ssl.SSLSocket):
                    try:
                        conn.settimeout(5)  # a printer that never answers must not stall a finished upload
                        conn.unwrap()
                    except (ssl.SSLError, OSError, ValueError):
                        pass  # a peer that does not answer the close notification must not fail an upload that was sent in full
            finally:
                conn.close()
            try:
                ftp.voidresp()
            except (ssl.SSLError, EOFError, TimeoutError, ConnectionError):
                pass  # Bambu's FTP server often drops the control channel after the transfer; verify by size instead
            try:
                remote_size = ftp.size(remote_name)
            except (ftplib.Error, OSError, EOFError):
                remote_size = None
            if remote_size is not None and remote_size != size:
                raise PrinterError(f"Upload incomplete ({remote_size} of {size} bytes). Is the SD card full?")
        except ftplib.error_perm as e:
            if str(e).startswith("530"):
                raise PrinterError("The printer rejected the access code (FTP login failed)")
            if str(e)[:3] in ("553", "552"):
                where = "a USB drive (FAT32 or exFAT)" if self.model in USB_STORAGE else "an SD card"
                raise PrinterError(f"The printer has {NO_STORAGE}. Plug in {where} with free space ({e})")
            raise PrinterError(f"The printer refused the upload: {e}")
        except ftplib.error_temp as e:
            if str(e)[:3] == "452":
                raise PrinterError(f"The printer has {NO_STORAGE}: its storage is full ({e})")
            raise PrinterError(f"The printer broke off the upload: {e}")
        except (socket.timeout, TimeoutError):
            raise PrinterError(f"Timed out talking to the printer at {self.host}:{self.ftp_port}")
        except ssl.SSLError as e:
            raise PrinterError(f"Secure connection to the printer failed: {e.reason or e}")
        except OSError as e:
            raise PrinterError(f"Cannot reach the printer at {self.host}:{self.ftp_port} ({e.strerror or e})")
        finally:
            try:
                ftp.quit()
            except Exception:
                ftp.close()


class PrinterError(AdapterError):
    """A failure the user can act on; surfaced by the API as a 502 with this message."""


NO_STORAGE = "nowhere to save the print"          # also how a storage problem is recognised when it comes through a gateway
USB_STORAGE = {"P2S", "H2D"}                      # models that keep network prints on a USB drive, not an SD card
REUSE_TLS_SESSION = {"P2S"}
NEW_START_COMMAND = {"P2S"}

BUSY_STATES = {"RUNNING", "PREPARE", "PAUSE"}
START_WAIT_S = 12
FULL_STATUS_S = 300     # ask for the whole status this often; Bambu printers otherwise send only what changed


AUTH_REJECTED = "0500_0500_0001_0007"


def _hms_code(e: dict[str, Any]) -> str:
    a, c = int(e.get("attr", 0)), int(e.get("code", 0))
    return "%04X_%04X_%04X_%04X" % ((a >> 16) & 0xFFFF, a & 0xFFFF, (c >> 16) & 0xFFFF, c & 0xFFFF)


def _hms_key(e: dict[str, Any]) -> tuple:
    return (e.get("attr"), e.get("code"), e.get("timestamp"))


def _plate_md5(bundle: Path, plate: str) -> str:
    import zipfile
    try:
        with zipfile.ZipFile(bundle) as z:
            return z.read(plate + ".md5").decode().strip()
    except (KeyError, zipfile.BadZipFile, OSError):
        return ""


EXTERNAL_SLOT = 254      # Bambu's id for the external spool holder


def _parse_tray(tray: dict[str, Any], slot: int) -> dict[str, Any]:
    ttype = AMS_TYPE_ALIASES.get(tray.get("tray_type", ""), tray.get("tray_type", ""))
    # only a spool with Bambu's tag has a known weight: without one some printers send 0, which is not "empty"
    untagged = "tag_uid" in tray and not str(tray["tag_uid"]).strip("0")
    return {"slot": slot, "type": ttype, "color": "#" + (tray.get("tray_color") or "888888")[:6].lower(), "remain": -1 if untagged else tray.get("remain", 100)}


def _slot(unit: int, tray: int) -> int:
    return unit if unit >= 128 else unit * 4 + tray          # an AMS HT holds one spool and is numbered from 128


def _merge_units(known: dict[int, dict[int, dict]], ams: dict[str, Any], delta: bool) -> dict[int, dict[int, dict]]:
    """The AMS trays by unit and position. A full report replaces everything; a change keeps what it does not mention."""
    out = {u: dict(t) for u, t in known.items()} if delta else {}
    for unit in ams["ams"]:
        u = int(unit.get("id", 0))
        trays = out.setdefault(u, {})
        for tray in unit.get("tray", []):
            i = int(tray.get("id", 0))
            only_id = not (set(tray) - {"id"})                # how a printer says a position is empty
            trays[i] = {**trays.get(i, {}), **tray} if delta and not only_id and "tray_type" not in tray else dict(tray)
    try:
        there = int(str(ams["tray_exist_bits"]), 16)          # which positions hold a spool, as the printer sees it
    except (KeyError, ValueError):
        return out
    for u, trays in out.items():
        for i in trays:
            if u < 4 and not there >> (u * 4 + i) & 1:
                trays[i] = {"id": str(i)}
    return out


def _parse_ams(units: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [_parse_tray(t, _slot(u, i)) for u, trays in _merge_units({}, {"ams": units}, False).items() for i, t in trays.items()]


def check_host(host: str, resolve: bool = True) -> None:
    """Refuse targets that can never be a printer on the LAN (loopback, link-local/metadata, multicast). With resolve=False a
    host name is accepted unchecked (it only means something on a remote gateway's network); an address is still checked."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        if not resolve:
            return
        try:
            ip = ipaddress.ip_address(socket.gethostbyname(host))
        except (socket.gaierror, ValueError, UnicodeError):
            raise ValueError(f"Cannot resolve host {host!r}")
    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        raise ValueError(f"{host} is not an allowed printer address")


def probe(host: str, port: int, serial: str, code: str, timeout: float = 6.0) -> dict[str, Any]:
    """One-shot MQTT connection test used by the admin UI. Never stores anything."""
    check_host(host)
    done = threading.Event()
    result: dict[str, Any] = {"ok": False, "error": "No response from printer"}
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"slicyrs-probe-{int(time.time())}")
    c.username_pw_set("bblp", code)
    c.tls_set(cert_reqs=ssl.CERT_NONE)
    c.tls_insecure_set(True)

    def on_connect(client, userdata, flags, rc, props=None):
        if rc != 0:
            result.update(ok=False, error="Printer rejected the access code" if str(rc) in ("Not authorized", "5", "134")
                          else f"MQTT refused: {rc}")
            done.set()
            return
        client.subscribe(f"device/{serial}/report")
        client.publish(f"device/{serial}/request", json.dumps({"pushing": {"sequence_id": "0", "command": "pushall"}}))

    def on_message(client, userdata, msg):
        try:
            rep = json.loads(msg.payload).get("print")
        except ValueError:
            return
        if rep:
            result.update(ok=True, error=None, state=rep.get("gcode_state"), ams=_parse_ams((rep.get("ams") or {}).get("ams", [])))
            done.set()

    c.on_connect, c.on_message = on_connect, on_message
    try:
        c.connect(host, port, keepalive=10)
        c.loop_start()
        done.wait(timeout)
    except OSError as e:
        result.update(ok=False, error=f"Cannot reach {host}:{port} ({e.strerror or e})")
    finally:
        c.loop_stop()
        try:
            c.disconnect()
        except Exception:
            pass
    return result

