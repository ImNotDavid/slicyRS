"""Fixes from the usability audit: colour, the pool's rules for direct prints, honest waiting messages, plate checks, and speed."""
import time

import pytest

from app import allocator, bedstate, forecast, mailer, outcomes, retention, store, upkeep
from app.storage import JOBS, files
from conftest import VALID, make_user, slice_model, upload
from test_pipeline import CLEAR
from test_queue import pooled_job

BLACK, BLUE = "#111111", "#1f5fd6"


def load(pid, *trays):
    store.printers.update(pid, status={"state": "IDLE", "ams": [{"slot": i, "type": t, "color": c, "remain": 80} for i, (t, c) in enumerate(trays)]})


@pytest.fixture()
def two(client, fleet):
    """Two printers in use: black only, and black with blue in the second slot."""
    for k in ("mini", "h2d"):
        store.printers.update(fleet[k], enabled=False)
    load(fleet["p1s"], ("PLA", BLACK))
    load(fleet["x1c"], ("PLA", BLACK), ("PLA", BLUE))
    return fleet


def test_a_direct_slice_goes_to_the_printer_and_slot_with_the_chosen_colour(client, two):
    m = upload(client, VALID / "cube_binary.stl").json()["id"]
    _, j = slice_model(client, m, colour=BLUE)
    assert j["printer_id"] == two["x1c"] and j["loaded_slot"] == 1 and j["colour"] == BLUE
    r = client.post("/api/assign", json={"model_id": m, "filament": "PLA", "colour": BLUE}).json()
    assert r["chosen"] == two["x1c"] and "Blue PLA is not loaded" in next(c for c in r["candidates"] if c["printer_id"] == two["p1s"])["blockers"]


def test_only_queue_managers_start_a_print_directly_and_never_on_an_unchecked_plate(client, two):
    member = make_user(client, "direct.member@imperial.ac.uk")
    _, j = slice_model(member, upload(member, VALID / "cube_binary.stl").json()["id"])
    r = member.post(f"/api/jobs/{j['id']}/print")
    assert r.status_code == 403 and "pool" in r.json()["detail"]
    _, a = slice_model(client, upload(client, VALID / "cube_binary.stl").json()["id"])
    files.write_bytes(JOBS, a["id"], "b.3mf", b"x")
    store.jobs.update(a["id"], bundle="b.3mf")
    r = client.post(f"/api/jobs/{a['id']}/print")
    assert r.status_code == 409 and "not been confirmed clear" in r.json()["detail"]


def test_a_direct_print_obeys_the_groups_longest_print(client, two):
    _, a = slice_model(client, upload(client, VALID / "cube_binary.stl").json()["id"])
    store.jobs.update(a["id"], stats={**a["stats"], "time_s": 7200})
    gid = store.jobs.get(a["id"])["group_id"]
    store.groups.update(gid, max_print_h=1)
    try:
        r = client.post(f"/api/jobs/{a['id']}/print")
        assert r.status_code == 409 and "at most 1 h" in r.json()["detail"]
    finally:
        store.groups.update(gid, max_print_h=None)


def test_waiting_messages_are_one_sentence_and_name_nobody_elses_job(client, two):
    me = client.get("/api/me").json()
    for pid in (two["p1s"], two["x1c"]):
        bedstate.set_state(pid, "clear", "manual")
        store.jobs.put("h" + pid, {"id": "h" + pid, "name": "secret-project.stl", "phase": "printing", "printer_id": pid, "owner_id": "x", "created": 1})
    first, second = pooled_job(me, "a", time.time() - 5), pooled_job(me, "b", time.time())
    for j in (first, second):
        store.jobs.update(j, colour=BLACK)
    w = allocator.waiting_reason(store.jobs.get(second))
    assert w == "Waiting for a printer with black PLA to finish its current print (1 ahead of you)"
    store.jobs.delete("h" + two["p1s"])
    bedstate.set_state(two["p1s"], "unknown", "restart")
    assert allocator.waiting_reason(store.jobs.get(first)) == "Waiting for someone to check that the plate is empty on p1s"


def test_a_job_whose_spool_was_swapped_can_change_colour_and_keep_its_place(client, two):
    member = make_user(client, "swap.member@imperial.ac.uk")
    jid = pooled_job(member.get("/api/me").json(), "blue", 1000.0)
    store.jobs.update(jid, colour=BLUE)
    load(two["x1c"], ("PLA", BLACK))
    assert "Choose another colour" in allocator.waiting_reason(store.jobs.get(jid))
    assert member.post(f"/api/jobs/{jid}/colour", json={"colour": BLUE}).status_code == 409
    r = member.post(f"/api/jobs/{jid}/colour", json={"colour": "any"})
    assert r.status_code == 200 and r.json()["colour"] == "any" and r.json()["submitted_at"] == 1000.0
    assert make_user(client, "swap.other@imperial.ac.uk").post(f"/api/jobs/{jid}/colour", json={"colour": "any"}).status_code == 404


def test_the_forecast_uses_a_printer_with_the_colour_and_says_when_a_plate_needs_checking(client, two):
    job = {"id": "f", "dims": [20, 20, 20], "filament": "PLA", "preset": "0.20mm Standard", "colour": BLUE, "stats": {"time_s": 600}}
    f = forecast.predict(job)
    assert f["printer_id"] == two["x1c"] and f["plate_check"] is True
    bedstate.set_state(two["x1c"], "clear", "manual")
    assert forecast.predict(job)["plate_check"] is False


def test_looking_at_a_slice_in_the_workspace_does_not_push_the_ready_time_back(client, two):
    job = {"id": "f", "dims": [20, 20, 20], "filament": "PLA", "preset": "0.20mm Standard", "colour": BLUE, "stats": {"time_s": 600}}
    before = forecast.predict(job, 1000.0)["earliest_finish"]
    slice_model(client, upload(client, VALID / "cube_binary.stl").json()["id"], colour=BLUE)
    assert forecast.predict(job, 1000.0)["earliest_finish"] == before


def test_submitting_what_was_just_sliced_does_not_slice_it_again(client, two):
    store.printers.update(two["x1c"], model="P2S")                         # the preview printer's model
    m = upload(client, VALID / "cube_binary.stl").json()["id"]
    _, j = slice_model(client, m, colour=BLUE)
    body = {"model_id": m, "filament": "PLA"}
    d = client.post("/api/jobs/preview", json=body).json()
    assert d["phase"] == "previewed" and d["preview"]["time_s"] == j["stats"]["time_s"]
    changed = client.post("/api/jobs/preview", json={**body, "scale": 2.0}).json()
    assert changed["phase"] != "previewed" or not changed.get("preview")   # anything different is sliced afresh


def test_staff_can_clear_a_failed_plate_and_put_the_printer_back_in_one_go_but_owners_cannot(client, two):
    member = make_user(client, "ready.member@imperial.ac.uk")
    me, pid = member.get("/api/me").json(), two["p1s"]
    store.jobs.put("bad1", {"id": "bad1", "name": "x", "phase": "failed", "printer_id": pid, "owner_id": me["id"], "started_at": time.time(), "created": 1})
    upkeep.flag_attention(pid, "the last print failed")
    member.post(f"/api/printers/{pid}/bed/clear", json={"ready": True})
    assert upkeep.unavailable(store.printers.get(pid))
    client.post(f"/api/printers/{pid}/bed/clear", json={**CLEAR, "ready": True})
    assert upkeep.unavailable(store.printers.get(pid)) is None


def test_home_tells_staff_which_plates_to_check_after_a_restart(client, two):
    for pid in (two["p1s"], two["x1c"]):
        bedstate.set_state(pid, "clear", "manual")
    assert client.get("/api/home").json()["fleet"]["plates_to_clear"] == []
    store.settings.delete("restart_told")
    mailer.outbox.clear()
    n = bedstate.reset_all()
    make_user(client, "restart.op@imperial.ac.uk")
    store.users.update(next(u["id"] for u in store.users.all() if u["email"] == "restart.op@imperial.ac.uk"), operator=True)
    bedstate.tell_after_restart(n)
    bedstate.tell_after_restart(n)                                     # a second restart soon after says nothing new
    assert n == 2 and len([m for m in mailer.outbox if m["to"] == "restart.op@imperial.ac.uk"]) == 1
    assert {p["state"] for p in client.get("/api/home").json()["fleet"]["plates_to_clear"]} == {"unknown"}


def test_a_failed_print_sends_one_message_not_also_finished(client, two):
    member = make_user(client, "failed.member@imperial.ac.uk")
    me, pid = member.get("/api/me").json(), two["p1s"]
    store.jobs.put("f1", {"id": "f1", "name": "x.stl", "phase": "printing", "printed": True, "remote_name": "x.gcode.3mf", "printer_id": pid, "printer_name": "p1s",
                          "owner_id": me["id"], "owner_email": me["email"], "started_at": time.time(), "created": 1, "filament": "PLA"})
    mailer.outbox.clear()
    outcomes.on_status(pid, {"state": "FAILED", "subtask_name": "x", "layer_num": 9, "total_layer_num": 90})
    bedstate.set_state(pid, "occupied", "printer", finished=True)
    bedstate.reminders()
    mine = [m for m in mailer.outbox if m["to"] == me["email"]]
    assert len(mine) == 1 and "failed" in mine[0]["subject"] and "/#/jobs/f1" in mine[0]["body"]


def test_uploading_the_same_file_again_reuses_the_part(client):
    c = make_user(client, "dupe.member@imperial.ac.uk")
    a, b = (upload(c, VALID / "cube_binary.stl").json()["id"] for _ in range(2))
    assert a == b and len(c.get("/api/parts").json()["parts"]) == 1
    assert upload(c, VALID / "sphere.stl").json()["id"] != a
    assert upload(make_user(client, "dupe.other@imperial.ac.uk"), VALID / "cube_binary.stl").json()["id"] != a
    c.delete(f"/api/parts/{a}")
    assert upload(c, VALID / "cube_binary.stl").json()["id"] != a


def test_clean_up_keeps_the_small_pictures(client):
    c = make_user(client, "keep.member@imperial.ac.uk")
    me, old = c.get("/api/me").json(), time.time() - 400 * 86400
    store.jobs.put("old1", {"id": "old1", "name": "x", "state": "done", "phase": "printed", "owner_id": me["id"], "created": old, "photo_at": old, "gcode": "g.gcode"})
    files.create(JOBS, "old1")
    for n in ("thumb.png", "plate_photo.jpg", "g.gcode"):
        files.write_bytes(JOBS, "old1", n, b"data")
    retention.run()
    assert sorted(files.names(JOBS, "old1")) == ["plate_photo.jpg", "thumb.png"]
    assert c.get("/api/jobs/old1/thumbnail.png").content == b"data" and c.get("/api/jobs/old1/photo.jpg").content == b"data"
    assert c.get("/api/jobs/old1/gcode").status_code == 410


def test_job_lists_are_short_say_when_there_is_more_and_search_everything(client):
    c = make_user(client, "many.member@imperial.ac.uk")
    uid = c.get("/api/me").json()["id"]
    for i in range(12):
        store.jobs.put(f"many{i}", {"id": f"many{i}", "name": f"part {i}", "phase": "pooled" if i == 0 else "printed", "owner_id": uid, "created": i + 1,
                                    "candidates": [1], "spec": {"goal": "draft", "settings": {"a": 1}}, "filament": "PLA", "dims": [1, 1, 1]})
    r = c.get("/api/jobs?limit=5")
    assert r.headers["X-More"] == "1" and [j["id"] for j in r.json()] == [f"many{i}" for i in (11, 10, 9, 8, 7, 0)]   # the waiting one is always there
    assert "candidates" not in r.json()[0] and r.json()[0]["spec"] == {"goal": "draft", "preset": None}
    assert [j["id"] for j in c.get("/api/jobs?limit=5&q=PART 3").json()] == ["many3"]
    store.jobs.delete("many0")


@pytest.mark.parametrize("backend", ["sqlite", "memory"])
def test_find_and_max(backend, tmp_path):
    from app.storage.memory_db import MemoryDatabase
    from app.storage.sqlite_db import SqliteDatabase
    c = (SqliteDatabase(tmp_path / "t.db") if backend == "sqlite" else MemoryDatabase()).collection("jobs")
    for i, (phase, owner) in enumerate([("a", "x"), ("b", "x"), ("a", "y"), (None, "y")]):
        c.put(str(i), {"id": str(i), "phase": phase, "owner_id": owner, "created": 10 - i, "on": i == 1, "name": f"Näme {i}"})
    c.put("4", {"id": "4", "owner_id": "z"})
    ids = lambda **k: [d["id"] for d in c.find(**k)]  # noqa: E731
    assert ids(phase="a") == ["0", "2"] and ids(phase=["a", "b"], owner_id="x") == ["0", "1"] and ids(phase=None) == ["3", "4"]
    assert ids(on=True) == ["1"] and ids(phase=[]) == [] and ids(newest="created", limit=2) == ["0", "1"]
    assert ids(text=("me 2", ("name",))) == ["2"] and c.max("created", owner_id="y") == 8 and c.max("created", owner_id="nobody") is None


def test_polled_lookups_use_an_index(tmp_path):
    from app.storage.sqlite_db import SqliteDatabase, _where
    db = SqliteDatabase(tmp_path / "t.db")
    for where in ({"phase": ["a", "b"]}, {"phase": ["a"], "printer_id": "p"}, {"printer_id": "p", "started_at": 1}, {"owner_id": "o"}, {"job_id": "j"}):
        sql, args = _where("jobs", where)
        plan = " ".join(r[3] for r in db.conn.execute(f"EXPLAIN QUERY PLAN SELECT body FROM docs WHERE {sql} ORDER BY rowid", args))
        assert "docs_" in plan, (where, plan)


def test_someone_else_clearing_tells_the_owner_and_a_stale_page_cannot_clear_a_newer_print(client, two):
    owner, helper = make_user(client, "left.behind@imperial.ac.uk"), make_user(client, "helper@imperial.ac.uk")
    me, pid = owner.get("/api/me").json(), two["p1s"]
    store.jobs.put("left1", {"id": "left1", "name": "x", "phase": "printed", "printer_id": pid, "owner_id": me["id"], "owner_email": me["email"], "started_at": time.time(), "created": 1})
    bedstate.set_state(pid, "occupied", "printer", finished=True)
    seen = next(p for p in helper.get("/api/room").json()["printers"] if p["id"] == pid)
    assert seen["show"] == "collect" and seen["can_clear"] and not seen["mine"]
    assert helper.post(f"/api/printers/{pid}/bed/clear", json={"seen_at": seen["bed_at"] - 60}).status_code == 400
    mailer.outbox.clear()
    assert helper.post(f"/api/printers/{pid}/bed/clear", json={"seen_at": seen["bed_at"]}).status_code == 200
    assert ["taken off" in m["subject"] for m in mailer.outbox if m["to"] == me["email"]] == [True]
    mailer.outbox.clear()
    bedstate.reset_all()                                      # it was clear before the restart: nobody's part is on it any more
    assert next(p for p in helper.get("/api/room").json()["printers"] if p["id"] == pid)["show"] == "check"
    helper.post(f"/api/printers/{pid}/bed/clear", json={})
    assert not [m for m in mailer.outbox if m["to"] == me["email"]]


def test_members_only_add_to_the_pool_and_operators_have_the_options(client, two):
    member = make_user(client, "plain.member@imperial.ac.uk")
    m = upload(member, VALID / "cube_binary.stl").json()["id"]

    def previewed():
        jid = member.post("/api/jobs/preview", json={"model_id": m, "filament": "PLA"}).json()["id"]
        end = time.time() + 30
        while member.get(f"/api/jobs/{jid}").json()["phase"] != "previewed" and time.time() < end:
            time.sleep(0.1)
        return jid
    assert member.get("/api/me").json()["can"]["print_options"] is False and client.get("/api/me").json()["can"]["print_options"] is True
    jid = previewed()
    for extra in ({"timelapse": True}, {"allow_batching": True}, {"pickup_by": time.time() + 9e5}):
        assert member.post(f"/api/jobs/{jid}/submit", json=extra).status_code == 403
    assert member.post(f"/api/jobs/{jid}/submit", json={}).status_code == 200


def test_the_print_room_shows_names_briefly_and_no_files(client, two):
    member = make_user(client, "room.member@imperial.ac.uk")
    uid = member.get("/api/me").json()["id"]
    store.users.update(uid, name="Nina Maria Novice")
    pid = two["p1s"]
    store.jobs.put("r1", {"id": "r1", "name": "secret-thing.stl", "phase": "printing", "printer_id": pid, "owner_id": uid, "started_at": time.time(), "created": 1})
    store.printers.update(pid, status={"state": "RUNNING", "progress": 40, "remaining_min": 12, "updated": 1000.0, "ams": []})
    jid = pooled_job(member.get("/api/me").json(), "waiting", time.time())
    store.jobs.update(jid, name="hidden-name.stl")
    r = client.get("/api/room")
    p = next(p for p in r.json()["printers"] if p["id"] == pid)
    assert p["show"] == "printing" and p["who"] == ["Nina N."] and p["eta"] == 1720.0 and not p["can_clear"]
    assert next(n for n in r.json()["next"] if n["id"] == jid)["who"] == "Nina N."
    assert "secret-thing" not in r.text and "hidden-name" not in r.text and "@" not in r.text


def test_the_wall_screen_needs_its_link_and_can_only_look(client, two):
    from fastapi.testclient import TestClient
    from app.main import app
    anon = TestClient(app)
    client.delete("/api/admin/screen")
    assert anon.get("/api/screen").status_code == 404 and anon.get("/api/room").status_code == 401
    key = client.post("/api/admin/screen").json()["key"]
    assert anon.get("/api/screen", headers={"X-Screen-Key": key}).json()["printers"]
    assert anon.post(f"/api/printers/{two['p1s']}/bed/clear", json={}, headers={"X-Screen-Key": key}).status_code == 401
    new = client.post("/api/admin/screen").json()["key"]
    assert new != key and anon.get("/api/screen", headers={"X-Screen-Key": key}).status_code == 404
    assert make_user(client, "screen.member@imperial.ac.uk").get("/api/admin/screen").status_code == 403


def test_a_newer_preview_replaces_the_older_one_but_only_your_own(client, two):
    member, other = make_user(client, "again.member@imperial.ac.uk"), make_user(client, "again.other@imperial.ac.uk")
    m = upload(member, VALID / "cube_binary.stl").json()["id"]
    _, a = slice_model(member, m)
    _, b = slice_model(member, m, scale=1.1, replaces=a["id"])
    assert store.jobs.get(a["id"]) is None and b["state"] == "done"
    mo = upload(other, VALID / "cube_binary.stl").json()["id"]
    slice_model(other, mo, replaces=b["id"])
    assert store.jobs.get(b["id"])
    store.jobs.update(b["id"], draft=False)                   # it was really printed: never dropped
    slice_model(member, m, replaces=b["id"])
    assert store.jobs.get(b["id"])
