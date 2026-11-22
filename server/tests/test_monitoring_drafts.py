from datetime import datetime

from fastapi.testclient import TestClient

from app.domain.changes import KOREA_TIME
from app.domain.models import Fact, RecordDraft
from app.draft_export import render_record
from app.main import create_app
from app.settings import Settings


def offline_visit(client, answers):
    session_id = client.post("/api/sessions", json={"client_id": "c001"}).json()["id"]
    for text in ["안부 물어봐요.", *answers]:
        assert client.post(f"/api/sessions/{session_id}/reply", json={"text": text}).status_code == 200
    assert client.post(f"/api/sessions/{session_id}/end").status_code == 200
    session = client.get(f"/api/sessions/{session_id}").json()
    assert session["extraction"] == "skipped" and not session["facts"]
    day = datetime.fromisoformat(session["ended_at"]).astimezone(KOREA_TIME).date().isoformat()
    return session, {"period_start": day, "period_end": day}


def test_monitoring_record_includes_direct_answers_and_preserves_approved_version():
    with TestClient(create_app(Settings(dev_no_auth=True))) as client:
        text = "아침에는 죽을 먹었어요."
        session, period = offline_visit(client, [text, "모르겠어요."])
        created = client.post("/api/clients/c001/drafts", json=period)
        assert created.status_code == 200
        draft = created.json()
        path = f"/api/drafts/{draft['id']}"
        recorded = [row for row in draft["sentences"] if row["text"] != "미기록"]
        assert len(recorded) == 1 and recorded[0]["field"] == "condition_change"
        source, = recorded[0]["fact_refs"]
        assert source["session_id"] == session["id"] and source["fact_index"] is None
        assert source["quote"] == source["turn_text"] == session["turns"][source["turn_index"]]["text"] == text
        assert text in recorded[0]["text"] and len(draft["sentences"]) == 5
        assert client.get(path + "/source-status").json()["is_current"]
        updated = client.patch(path, json={"revision": draft["revision"], "sentences": [
            {"id": "empty:overall_opinion", "text": "다음 통화에서 식사를 다시 확인할 예정입니다."},
        ]}).json()
        approved = client.post(path + "/approve", json={"revision": updated["revision"]}).json()
        assert approved["status"] == "approved"
        export = client.get(path + "/export").text
        assert export.count(">미기록</p>") == 3 and text in export and "다음 통화에서 식사를" in export

        # Old machine-written placeholders are displayed as missing without rewriting staff wording.
        first, *remaining = approved["sentences"]
        old = RecordDraft.model_validate(approved | {"sentences": [first | {"text": "이전 자동 안내 문구"}, *remaining]})
        assert old.sentences[0].id == "empty:service_use"
        html = render_record(old, client.app.state.registry)
        assert "이전 자동 안내 문구" not in html and "다음 통화에서 식사를" in html

        offline_visit(client, ["요즘은 하루 세 끼예요."])
        assert not client.get(path + "/source-status").json()["is_current"]
        newer = client.post(path + "/refresh", json={"revision": approved["revision"]}).json()
        assert newer["source_record_id"] == draft["id"] and newer["generation"] == 2
        assert client.get(path).json() == approved


def test_monitoring_draft_requires_a_substantive_response_when_extraction_was_skipped():
    with TestClient(create_app(Settings(dev_no_auth=True))) as client:
        _, period = offline_visit(client, ["모르겠어요."])
        assert client.post("/api/clients/c001/drafts", json=period).status_code == 422


def test_partially_extracted_session_uses_each_source_once_and_preserves_uncertain_values():
    with TestClient(create_app(Settings(dev_no_auth=True))) as client:
        answers = ["하루 두 끼 먹어요.", "약을 빠뜨린 적 없어요.", "넘어진 적 없어요.", "외출은 했는데 횟수는 기억이 안 나요."]
        session, period = offline_visit(client, answers)
        source_id = session["id"]
        turns = {turn["text"]: turn["index"] for turn in session["turns"]}
        store = client.app.state.store
        with store.lock:
            record = store.sessions[source_id]
            record.extraction = "done"
            record.facts = [Fact.model_validate({
                "session_id": source_id, "domain": domain, "item": item, "value": value, "certainty": certainty,
                "period": observation_period, "evidence_turn": turns[text], "evidence_quote": text,
            }) for (domain, item, value, certainty, observation_period), text in zip([
                ("meal", "meals_per_day", 2, "inferred", "since_last"),
                ("medication", "missed_dose", False, "confirmed", "today"),
                ("fall_safety", "fell", False, "confirmed", "earlier"),
                ("mobility", "outings", None, "unconfirmed", "since_last"),
            ], answers)]
        draft = client.post("/api/clients/c001/drafts", json=period).json()
        observations = [row for row in draft["sentences"] if row["fact_refs"]]
        sources = [row["fact_refs"][0] for row in observations]
        assert sorted((source["quote"], source["fact_index"]) for source in sources) == sorted([
            (answers[1], 1), (answers[3], None),
        ])
        assert draft["inferences"][0]["fact_refs"][0]["quote"] == answers[0]
        assert draft["followups"][0]["items"] == ["outings"]
