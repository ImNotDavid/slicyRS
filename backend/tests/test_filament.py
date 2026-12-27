"""Filament inventory (2.10): spools, weight taken off by prints, cost, staff only."""
import time
import uuid

from app import filament, outcomes, store
from conftest import make_user


def test_staff_add_and_correct_spools_and_members_cannot(client, fleet):
    member = make_user(client, "fil.member@imperial.ac.uk")
    assert member.get("/api/filament").status_code == 403
    r = client.post("/api/filament/spools", json={"material": "PLA", "colour_name": "Blue", "colour_hex": "#2f6bff", "brand": "Bambu",
                                                  "start_g": 1000, "price": 24.0, "printer_id": fleet["mini"]})
    assert r.status_code == 200
    s = r.json()
    assert s["remaining_g"] == 1000 and s["percent"] == 100 and s["cost_per_kg"] == 24.0 and s["printer_name"] == "mini"
    assert client.post("/api/filament/spools", json={"material": "Unobtainium", "start_g": 1000}).status_code == 400
    assert client.post("/api/filament/spools", json={"material": "PLA", "start_g": 1000, "remaining_g": 2000}).status_code == 400
    u = client.put(f"/api/filament/spools/{s['id']}", json={"material": "PLA", "start_g": 1000, "remaining_g": 640, "colour_hex": "#2f6bff"}).json()
    assert u["remaining_g"] == 640 and u["percent"] == 64
    listing = client.get("/api/filament").json()
    assert listing["totals"]["PLA"]["remaining_g"] >= 640
    assert client.delete(f"/api/filament/spools/{s['id']}").status_code == 200


def test_a_finished_print_takes_its_grams_off_the_loaded_spool(client, fleet):
    s = filament.add({"material": "PLA", "start_g": 1000, "printer_id": fleet["mini"], "colour_hex": "#ffffff"}, {"email": "t@x"})
    pid = fleet["mini"]
    jid = uuid.uuid4().hex[:8]
    store.jobs.put(jid, {"id": jid, "name": "Used", "printer_id": pid, "printer_name": "mini", "phase": "printing", "printed": True, "filament": "PLA",
                         "remote_name": "used-1.gcode.3mf", "stats": {"filament_g": 42.5}, "started_at": time.time() - 100, "created": time.time(), "state": "done"})
    outcomes.on_status(pid, {"state": "FINISH", "subtask_name": "used-1"})
    assert store.spools.get(s["id"])["remaining_g"] == 957.5
    store.spools.delete(s["id"])


def test_a_failed_print_takes_only_what_it_printed_and_other_materials_are_untouched(client, fleet):
    pla = filament.add({"material": "PLA", "start_g": 1000, "printer_id": fleet["p1s"], "colour_hex": "#ffffff"}, {"email": "t@x"})
    petg = filament.add({"material": "PETG", "start_g": 1000, "printer_id": fleet["p1s"], "colour_hex": "#000000"}, {"email": "t@x"})
    filament.after_print({"id": "j", "filament": "PLA", "stats": {"filament_g": 100}}, fleet["p1s"], {"outcome": "failed", "percent": 25})
    assert store.spools.get(pla["id"])["remaining_g"] == 975 and store.spools.get(petg["id"])["remaining_g"] == 1000
    for s in (pla, petg):
        store.spools.delete(s["id"])


def test_an_admin_switches_filament_tracking_off_and_on(client, fleet):
    op = make_user(client, "fil.op@imperial.ac.uk")
    store.users.update(op.get("/api/me").json()["id"], operator=True)
    pid = fleet["mini"]
    store.printers.update(pid, status={"state": "IDLE", "ams": [{"slot": 0, "type": "PLA", "color": "#111111", "remain": 80}]})
    s = filament.add({"material": "PLA", "start_g": 1000, "printer_id": pid, "colour_hex": "#ffffff"}, {"email": "t@x"})
    job = {"id": "ft1", "filament": "PLA", "stats": {"filament_g": 100}}
    assert op.get("/api/me").json()["can"]["filament"] is True
    assert op.put("/api/admin/features/filament_tracking", json={"on": False}).status_code == 403
    assert client.put("/api/admin/features/nonsense", json={"on": False}).status_code == 404
    try:
        assert client.put("/api/admin/features/filament_tracking", json={"on": False}).json() == {"filament_tracking": False}
        assert op.get("/api/me").json()["can"]["filament"] is False and op.get("/api/filament").status_code == 409
        filament.after_print(job, pid, {"outcome": "finished"})
        assert store.spools.get(s["id"])["remaining_g"] == 1000                     # kept as it was, and not counted down
        assert any(m["material"] == "PLA" for m in op.get("/api/filament/loaded").json())   # what the printers hold is still offered
    finally:
        client.put("/api/admin/features/filament_tracking", json={"on": True})
    filament.after_print(job, pid, {"outcome": "finished"})
    assert store.spools.get(s["id"])["remaining_g"] == 900 and op.get("/api/filament").status_code == 200
    store.spools.delete(s["id"])
