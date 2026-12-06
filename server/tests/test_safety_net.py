"""A check-in that fails to happen, or an answer sent under load, must still reach staff."""

from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.settings import Settings


@pytest.fixture
def client():
    with TestClient(create_app(Settings(dev_no_auth=True))) as client:
        yield client


def post(client, path, **body):
    response = client.post(path, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def ringing_call(client):
    call = post(client, "/api/clients/c001/calls/web", request_id=str(uuid4()))["call"]
    return post(client, f"/api/calls/{call['id']}/ring", revision=call["revision"])["call"]


def start(client):
    return post(client, "/api/sessions", client_id="c001")["id"]


def say(client, session_id, text):
    return post(client, f"/api/sessions/{session_id}/reply", text=text)


@pytest.mark.parametrize("action, rule_id", [
    ("missed", "no_answer.missed"), ("decline", "no_answer.declined"),
])
def test_unanswered_web_call_raises_one_watch_alert(client, action, rule_id):
    call = ringing_call(client)
    for _ in range(2):
        post(client, f"/api/calls/{call['id']}/{action}", revision=call["revision"])
    alerts = client.get("/api/alerts").json()
    assert [alert | {"id": "alert"} for alert in alerts] == [{
        "id": "alert", "client_id": "c001", "call_id": call["id"], "session_id": None,
        "severity": "watch", "source": "no_answer", "rule_id": rule_id,
        "evidence_quotes": [], "status": "new",
    }]
    assert client.get("/api/alerts?client_id=c001").json() == alerts
    assert client.get("/api/alerts?client_id=c002").json() == []


def test_cancelling_a_call_before_it_is_answered_raises_no_alert(client):
    call = ringing_call(client)
    post(client, f"/api/calls/{call['id']}/end", revision=call["revision"])
    assert client.get("/api/alerts").json() == []


def test_missed_call_alert_is_handled_like_any_other_and_survives_a_restart(tmp_path):
    settings = Settings(dev_no_auth=True, session_db_path=tmp_path / "sessions.db")
    with TestClient(create_app(settings)) as client:
        call = ringing_call(client)
        post(client, f"/api/calls/{call['id']}/missed", revision=call["revision"])
        path = f"/api/alerts/{client.get('/api/alerts').json()[0]['id']}"
        assert client.patch(path, json={"status": "resolved"}).status_code == 409
        acknowledged = client.patch(path, json={"status": "acknowledged"})
        assert (acknowledged.status_code, acknowledged.json()["status"]) == (200, "acknowledged")
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/alerts").json() == [acknowledged.json()]
        assert client.patch(path, json={"status": "resolved"}).json()["status"] == "resolved"


def test_emergency_reply_gets_through_an_exhausted_rate_limit():
    with TestClient(create_app(Settings(dev_no_auth=True, requests_per_minute=1))) as client:
        session_id = start(client)
        assert client.post("/api/sessions", json={"client_id": "c001"}).status_code == 429
        view = say(client, session_id, "숨을 못 쉬겠어")
        assert (view["state"], view["alerts"][0]["severity"]) == ("escalated", "urgent")


def test_other_traffic_cannot_use_up_the_voice_allowance():
    with TestClient(create_app(Settings(dev_no_auth=True, requests_per_minute=1))) as client:
        start(client)
        audio = {"audio": ("answer.webm", b"audio", "audio/webm")}
        assert client.post("/api/voice/transcribe", files=audio).status_code == 200
        assert client.post("/api/voice/transcribe", files=audio).status_code == 429


@pytest.mark.parametrize("stop", ["button", "그만할게요"])
def test_stopping_before_the_last_question_is_not_recorded_as_completed(client, stop):
    session_id = start(client)
    say(client, session_id, "네")
    say(client, session_id, "하루에 두 끼 먹어요")
    if stop == "button":
        view = post(client, f"/api/sessions/{session_id}/end")
    else:
        view = say(client, session_id, stop)
    assert (view["state"], view["awaiting_reply"]) == ("stopped", False)
    row = client.get("/api/call-history").json()[0]
    assert (row["state"], row["review_status"]) == ("stopped", "pending")


def test_hanging_up_a_web_call_midway_marks_the_call_stopped(client):
    call = ringing_call(client)
    call = post(client, f"/api/calls/{call['id']}/start", revision=call["revision"])["call"]
    detail = post(client, f"/api/calls/{call['id']}/end", revision=call["revision"])
    assert (detail["call"]["status"], detail["session"]["state"]) == ("stopped", "stopped")


def test_ending_after_every_question_was_asked_is_completed(client):
    session_id = start(client)
    while "더 하시고 싶은 말씀" not in say(client, session_id, "그냥 그래요")["turns"][-1]["text"]:
        pass
    assert post(client, f"/api/sessions/{session_id}/end")["state"] == "completed"
