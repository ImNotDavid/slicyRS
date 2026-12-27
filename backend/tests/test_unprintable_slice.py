"""A slice with nothing a printer can run (the mock slicer writes only preview G-code) is refused with a clear reason, and a pool
job that cannot start says so instead of showing "starting next" for ever."""
from conftest import VALID, slice_model, upload

from app import jobstate, pipeline, printing, slicer, store
from app.storage import JOBS, files


def test_printing_a_mock_slice_is_refused_with_the_reason(client, fleet):
    model = upload(client, VALID / "cube_binary.stl").json()
    _, job = slice_model(client, model["id"], printer_id=fleet["mini"])
    assert job["state"] == "done" and job["stats"]["mock"] and not job.get("bundle")
    r = client.post(f"/api/jobs/{job['id']}/print")
    assert r.status_code == 409 and "mock slicer" in r.json()["detail"]


def test_a_pool_job_that_cannot_start_records_why(client, fleet, monkeypatch):
    jid = "unprintable1"
    files.create(JOBS, jid)
    files.write_bytes(JOBS, jid, "input.stl", (VALID / "cube_binary.stl").read_bytes())
    files.publish(JOBS, jid)
    store.jobs.put(jid, {"id": jid, "name": "cube", "state": "slicing", "phase": "slicing", "created": 0, "owner_email": "a@x",
                         "printer_id": fleet["mini"], "printer_name": "mini", "printer_model": "A1 mini", "pooled": True,
                         "filament": "PLA", "input_file": "input.stl",
                         "spec": {"preset": "0.20mm Standard", "filament": "PLA", "settings": {}}})
    monkeypatch.setattr(slicer, "run", lambda *a, **k: {"gcode": "model.gcode", "bundle": None, "mock": True})
    pipeline.handle_slice({"job_id": jid})

    job = store.jobs.get(jid)
    assert job["phase"] == "ready" and "mock slicer" in job["start_blocked"]
    assert any(e["kind"] == "auto_start_failed" and "mock slicer" in e["data"]["reason"] for e in jobstate.events_for(jid))
    card = next(c for lane in client.get("/api/queue").json()["lanes"] for c in lane.get("coming") or [] if c["id"] == jid)
    assert "mock slicer" in card["start_blocked"]


def test_a_real_bundle_is_not_blocked():
    assert printing.no_bundle_reason({"bundle": "model.gcode.3mf"}) is None
