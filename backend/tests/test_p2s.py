"""The P2S: how it reports filament, takes a file and is told to print. The message shapes follow Bambu Studio and the community
clients; NOT YET CONFIRMED on a real P2S."""
import time

from app import allocator, assign, bambulan, bedstate, gateways, pipeline, store
from app.storage import JOBS, files
from conftest import make_user
from fake_printer import FakeFTPS
from test_print import CODE, bundle, ftps, make_job, make_link, me  # noqa: F401  (fixtures)

BLACK = {"tray_type": "PLA", "tray_color": "111111FF", "tag_uid": "0000000000000000", "remain": 0}


def link():
    seen = {}
    x = bambulan.LanLink.__new__(bambulan.LanLink)
    x.id, x.on_status = "x", lambda _i, u: seen.update(u)
    return x, seen


def test_the_external_spool_is_read_from_the_newer_field():
    x, _ = link()
    out = x._filament({"msg": 0, "vir_slot": [{"id": "255", **BLACK}], "vt_tray": {"id": "254", "tray_type": ""}})
    assert out["spool"] == {"slot": 254, "type": "PLA", "color": "#111111", "remain": -1}
    assert "spool" not in x._filament({"msg": 1, "vt_tray": {"tray_type": ""}})             # the old field does not wipe it


def test_a_change_keeps_what_it_does_not_mention_and_a_removed_spool_goes():
    x, _ = link()
    x._filament({"msg": 0, "ams": {"tray_exist_bits": "3", "ams": [{"id": "0", "tray": [{"id": "0", **BLACK}, {"id": "1", **BLACK, "tray_type": "PETG"}]}]}})
    out = x._filament({"msg": 1, "ams": {"ams": [{"id": "0", "tray": [{"id": "0", "tray_color": "FF0000FF"}]}]}})["ams"]
    assert [(t["slot"], t["type"], t["color"]) for t in out] == [(0, "PLA", "#ff0000"), (1, "PETG", "#111111")]
    out = x._filament({"msg": 1, "ams": {"tray_exist_bits": "2", "ams": [{"id": "0", "tray": [{"id": "0", "state": 9}]}]}})["ams"]
    assert [t["type"] for t in out] == ["", "PETG"]


def test_a_spool_without_bambus_tag_counts_as_loaded_and_an_ams_ht_has_its_own_number():
    x, _ = link()
    st = x._filament({"msg": 0, "ams": {"ams": [{"id": "0", "tray": [{"id": "2", **BLACK}]}, {"id": "128", "tray": [{"id": "0", **BLACK, "tray_type": "PETG"}]}]}})
    assert assign.loaded_slot(st, "PLA") == 2 and assign.loaded_slot(st, "PETG") == 128
    tagged = x._filament({"msg": 0, "ams": {"ams": [{"id": "0", "tray": [{"id": "2", **BLACK, "tag_uid": "A1B2"}]}]}})
    assert assign.loaded_slot(tagged, "PLA") is None                                          # a tagged spool at 0 % really is empty


def test_a_gateway_passes_the_external_spool_on():
    assert "spool" in gateways.STATUS_KEYS


def test_file_transfer_and_start_command(ftps, bundle):  # noqa: F811
    pid, x = make_link(ftps.port)
    x.model = "P2S"

    def cmd(slot, ams):
        store.printers.update(pid, status={"state": "IDLE", "ams": ams})
        x.send_print(bundle, "part-1.gcode.3mf", slot=slot)
        return x.client.published[-1][1]["print"]
    ams = [{"slot": s, "type": "PLA", "color": "#111111", "remain": -1} for s in (0, 6, 128)]
    a = cmd(6, ams)
    assert a["url"] == "ftp://part-1.gcode.3mf" and a["use_ams"] and a["ams_mapping"] == [6] and a["ams_mapping2"] == [{"ams_id": 1, "slot_id": 2}]
    assert a["vibration_cali"] is False and a["task_id"] != "0"
    assert cmd(128, ams)["ams_mapping2"] == [{"ams_id": 128, "slot_id": 0}]
    e = cmd(254, [])
    assert e["use_ams"] is False and e["ams_mapping"] == [-1] and e["ams_mapping2"] == [{"ams_id": 255, "slot_id": 0}]
    assert set(ftps.reused) == {(True, "TLSv1.2")}


def test_a_printer_with_nowhere_to_save_leaves_the_pool_and_the_job_goes_on(client, me, tmp_path):  # noqa: F811
    srv = FakeFTPS(tmp_path, CODE, storage=False)
    from app import main as app_main
    try:
        pid, x = make_link(srv.port)
        x.model = "P2S"
        store.printers.update(pid, name="Top left", model="P2S")
        app_main.links.links[pid] = x
        jid = make_job(me, pid)
        store.jobs.update(jid, phase="slicing", pooled=True, dims=[20, 20, 20], printer_name="Top left", submitted_at=time.time(), spec={"preset": "0.20mm Standard", "filament": "PLA", "settings": {}},
                          input_file="input.stl", printer_model="P2S")
        real = pipeline.slicer.run
        pipeline.slicer.run = lambda *a, **k: {"gcode": "model.gcode", "bundle": "model.gcode.3mf", "time_s": 60}
        try:
            pipeline.handle_slice({"job_id": jid})
        finally:
            pipeline.slicer.run = real
        j, p = store.jobs.get(jid), store.printers.get(pid)
        assert j["phase"] == "pooled" and j["printer_id"] is None and not j.get("start_blocked")
        assert "USB drive" in p["attention"]["reason"] and "553" in p["attention"]["reason"] and bedstate.get(p)["state"] == "clear"
        assert pid not in {f["id"] for f in allocator.free_printers()}
        room = next(r for r in make_user(client, "usb.member@imperial.ac.uk").get("/api/room").json()["printers"] if r["id"] == pid)
        assert room["show"] == "attention" and "USB drive" in room["note"]
    finally:
        srv.close()
        app_main.links.links.pop(pid, None)
        store.printers.delete(pid)
        store.jobs.delete(jid)
