from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.call_store import CallStore
from app.care_desk_samples import install_care_desk_samples
from app.domain.changes import KOREA_TIME
from app.domain.registry import load_registry
from app.main import PROJECT_ROOT, create_app
from app.plan_store import PlanStore
from app.session_store import SessionDatabase
from app.settings import Settings
from app.store import Store


def install(path, as_of):
    data = PROJECT_ROOT / "data"
    db = SessionDatabase(path)
    try:
        store = Store.load(data / "plans", db)
        plans = PlanStore(db.engine)
        store.plans = plans.overlay(store.plans)
        calls = CallStore(db.engine)
        registry = load_registry(data / "domains.yaml")
        return install_care_desk_samples(store, plans, calls, registry, data, as_of=as_of)
    finally:
        db.close()


def test_sample_calls_have_durable_evidence_and_preserve_staff_edits(tmp_path):
    path = tmp_path / "sessions.db"
    settings = Settings(dev_no_auth=True, session_db_path=path)
    as_of = datetime(2026, 11, 20, 17, tzinfo=KOREA_TIME)
    with TestClient(create_app(settings)) as client:
        existing = client.post("/api/sessions", json={"client_id": "c001"}).json()

    assert install(path, as_of) == 6
    with TestClient(create_app(settings)) as client:
        history = client.get("/api/call-history").json()
        samples = [row for row in history if row["session_id"] != existing["id"]]
        assert len(samples) == len({row["call_id"] for row in samples}) == 6
        assert len({row["client_id"] for row in samples}) == len({row["alias"] for row in samples}) == 3
        assert {row["review_status"] for row in samples} == {"pending", "draft", "approved"}
        has_estimated_outings = False
        for row in samples:
            assert row["call_id"] and row["channel"] == "demo"
            assert row["state"] == "completed" and datetime.fromisoformat(row["occurred_at"]) < as_of
            call = client.get(f"/api/calls/{row['call_id']}").json()
            session = call["session"]
            assert session["id"] == row["session_id"] == call["call"]["session_id"]
            url = f"/api/sessions/{session['id']}/interview-review"
            review = client.get(url).json()
            assert len(review["rows"]) >= 3
            answers = [item for item in review["rows"] if item["answer"] is not None]
            assert answers
            for item in answers:
                question, answer = item["question"], item["answer"]
                assert question["speaker"] == "ai" and answer["speaker"] == "elder"
                assert question["index"] + 1 == answer["index"]
                assert question == session["turns"][question["index"]]
                assert answer == session["turns"][answer["index"]]
                if item["label"] == "외출" and "네 번" in answer["text"] and "같" in answer["text"]:
                    has_estimated_outings = True
            if row["review_status"] == "approved":
                assert not review["can_edit"] and not any(item["editable"] for item in review["rows"])
                assert datetime.fromisoformat(review["approved_at"]) >= datetime.fromisoformat(session["ended_at"])
                assert client.put(url, json={"revision": review["revision"], "note": "수정", "summaries": {}}).status_code == 409
        assert has_estimated_outings

        draft = next(row for row in samples if row["review_status"] == "draft")
        draft_url = f"/api/sessions/{draft['session_id']}/interview-review"
        edit = {"revision": client.get(draft_url).json()["revision"], "note": "담당자가 추가한 메모", "summaries": {}}
        response = client.put(draft_url, json=edit)
        assert response.status_code == 200
        updated = response.json()

    assert install(path, as_of + timedelta(days=1)) == 0
    with TestClient(create_app(settings)) as client:
        assert client.get(draft_url).json() == updated
        assert client.get("/api/call-history").json() == history
        assert client.get(f"/api/sessions/{existing['id']}").json()["turns"] == existing["turns"]


def test_conflicting_client_rolls_back_entire_import(tmp_path):
    path = tmp_path / "sessions.db"
    settings = Settings(dev_no_auth=True, session_db_path=path)
    with TestClient(create_app(settings)) as client:
        plan = client.get("/api/clients/c001/plan").json()["plan"]
        plan["client"].update(id="demo-care-03", alias="기존 대상자")
        created = client.post("/api/clients", json=plan)
        assert created.status_code == 201
        original = created.json()
        original_clients = client.get("/api/clients").json()

    with pytest.raises(ValueError):
        install(path, datetime(2026, 11, 20, 17, tzinfo=KOREA_TIME))

    with TestClient(create_app(settings)) as client:
        assert client.get("/api/clients").json() == original_clients
        assert client.get("/api/clients/demo-care-03/plan").json() == original
        assert client.get("/api/call-history").json() == []
