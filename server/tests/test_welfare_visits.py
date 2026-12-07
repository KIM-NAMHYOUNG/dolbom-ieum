from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import hashlib
import json
from pathlib import Path
from threading import Event
from types import SimpleNamespace

from fastapi.testclient import TestClient
import anthropic
import pytest

from app.care_process import Step, add_months, add_workdays, progress
from app.domain.answers import offer_answer
from app.domain.changes import KOREA_TIME
from app.domain.welfare import WelfareCatalog
from app.io.llm import ChatMessage, ClaudeProvider, LLMError, LLMRequest, build_llm
from app.main import create_app
from app.safety.emergency import EmergencyHit, Level
from app.settings import Settings

DATA = Path(__file__).resolve().parents[2] / "data"


@pytest.fixture
def client():
    with TestClient(create_app(Settings(dev_no_auth=True))) as client:
        yield client


def visit(client, client_id="c001", interviewer="박봉사"):
    response = client.post("/api/visits", json={"client_id": client_id, "interviewer": interviewer})
    assert response.status_code == 200
    return response.json()


def answer(client, view, index, text):
    response = client.put(f"/api/visits/{view['session']['id']}/answers/{index}", json={"text": text})
    assert response.status_code == 200
    return response.json()


def finish(client, view):
    response = client.post(f"/api/visits/{view['session']['id']}/finish")
    assert response.status_code == 200
    return response.json()


def call_until_tip(client, answer_to_tip, client_id="c001"):
    view = client.post("/api/sessions", json={"client_id": client_id}).json()
    while "남겨 드릴까요?" not in view["turns"][-1]["text"]:
        view = client.post(f"/api/sessions/{view['id']}/reply", json={"text": "그냥 그래요"}).json()
    return client.post(f"/api/sessions/{view['id']}/reply", json={"text": answer_to_tip}).json()


@pytest.mark.parametrize("text,expected", [
    ("네, 부탁해요", "yes"), ("그래요 좀 알아봐 줘요", "yes"), ("응", "yes"),
    ("아니요, 괜찮아요", "no"), ("됐어요", "no"), ("이미 받고 있어요", "no"),
    ("고맙지만 저는 됐어요", "no"), ("안 알아봐 줘도 돼요", "no"), ("어, 좋지요. 한번 물어봐 주세요", "yes"),
    ("네, 괜찮아요", "unclear"), ("그게 뭔데요?", "unclear"), ("어제 병원 갔다 왔어요", "unclear"),
    ("잘됐네요", "unclear"), ("아이고 잘됐네, 안 그래도 필요했는데", "unclear"), ("아니 그런 게 있어요?", "unclear"),
    ("그거 괜찮네", "unclear"), ("괜찮네요, 한번 물어봐 줘요", "unclear"),
    ("안 받아 봤는데 한번 받아 볼게요", "unclear"), ("그만해 주세요", "unclear"),
    ("한 번만 더 말해 주세요", "unclear"), ("네?", "unclear"), ("부탁할 거 없어요", "unclear"), ("신청했어요", "unclear"),
])
def test_offer_answer(text, expected):
    assert offer_answer(text) == expected


def test_a_call_tells_one_tip_a_day_and_leaves_a_request(client):
    before = client.get("/api/clients/c001/welfare").json()
    assert before["offers"] == []
    call = call_until_tip(client, "네, 부탁해요")
    [offer] = client.get("/api/clients/c001/welfare").json()["offers"]
    assert (offer["tip_id"], offer["answer"], offer["reply"]) == (before["today"]["id"], "yes", "네, 부탁해요")
    assert [row["session_id"] for row in client.get("/api/welfare/requests").json()] == [call["id"]]

    again = visit(client)
    assert "복지 안내" not in [item["label"] for item in again["items"]]

    handled = client.post(f"/api/welfare/requests/{call['id']}/handled").json()
    assert handled["handled_at"] is not None
    assert client.post(f"/api/welfare/requests/{call['id']}/handled").json() == handled
    assert client.get("/api/welfare/requests").json() == []


def test_declined_tip_leaves_no_request(client):
    call_until_tip(client, "아니요, 괜찮아요")
    assert client.get("/api/welfare/requests").json() == []


@pytest.mark.parametrize("end", [
    lambda client, call: client.post(f"/api/sessions/{call}/end"),
    lambda client, call: client.post(f"/api/sessions/{call}/reply", json={"text": "그만해 주세요"}),
])
def test_ending_the_call_at_the_tip_completes_it_without_a_request(client, end):
    view = client.post("/api/sessions", json={"client_id": "c001"}).json()
    early = client.post("/api/sessions", json={"client_id": "c002"}).json()
    while "남겨 드릴까요?" not in view["turns"][-1]["text"]:
        view = client.post(f"/api/sessions/{view['id']}/reply", json={"text": "그냥 그래요"}).json()
    assert end(client, view["id"]).json()["state"] == "completed"
    assert end(client, early["id"]).json()["state"] == "stopped"
    assert client.get("/api/welfare/requests").json() == []


@pytest.mark.parametrize("reply,kept", [("네, 부탁해요", 0), ("요즘은 하루에 한 끼만 먹어요", 1)])
def test_health_facts_in_a_reply_to_the_tip_are_kept(client, reply, kept):
    def structured(system, user, schema, max_tokens):
        return schema.model_validate({"facts": [{
            "domain": "meal", "item": "meals_per_day", "value": 1, "certainty": "inferred",
            "period": "since_last", "evidence_turn": turn, "evidence_quote": reply}]})

    call = call_until_tip(client, reply)
    turn = next(turn["index"] for turn in call["turns"] if turn["text"] == reply)
    call = client.post(f"/api/sessions/{call['id']}/end").json()
    checkin = client.app.state.service
    checkin.llm = SimpleNamespace(structured=structured)
    checkin.store.sessions[call["id"]].extraction = "pending"
    checkin.run_extraction(call["id"])
    record = checkin.store.sessions[call["id"]]
    assert record.extraction == "done"
    assert len([fact for fact in record.facts if fact.evidence_turn == turn]) == kept


def test_tips_do_not_invite_emergency_words(client):
    tips = {tip.id: tip.say for tip in WelfareCatalog.load(DATA / "welfare.yaml").tips}
    assert not [tip_id for tip_id, say in tips.items() if "119" in say or "열 가지" in say]
    lexicon = client.app.state.service.lexicon
    for reply in (*tips.values(), "약이 많아서 헷갈려요", "단추 누르면 소방서에서 와요?"):
        assert lexicon.match(reply) is None, reply


def test_tips_skip_services_already_received_and_do_not_repeat_soon(client):
    catalog = WelfareCatalog.load(DATA / "welfare.yaml")
    plan = client.app.state.service.store.plans["c001"]
    received = {service.kind for service in plan.services}
    told = []
    for offset in range(14):
        day = date(2026, 12, 1) + timedelta(days=offset)
        tip = catalog.for_day(plan, day, told)
        assert not received & set(tip.covered_by)
        assert tip.id not in [tip_id for _, tip_id in told[-3:]]
        told.append((day, tip.id))
        assert catalog.for_day(plan, day, told) == tip


def test_visit_takes_answers_in_any_order_and_reaches_review(client):
    view = visit(client)
    assert visit(client, interviewer="다른 사람")["session"]["id"] == view["session"]["id"]
    labels = [item["label"] for item in view["items"]]
    assert labels[0] == "식사" and labels[-1] == "복지 안내"
    answer(client, view, len(labels) - 1, "네, 알아봐 주세요")
    answer(client, view, 1, "잊은 적 없어요")
    answer(client, view, 0, "세 끼 먹어요")
    view = answer(client, view, 0, "두 끼 먹어요")
    assert [item["answer"] for item in view["items"]][:2] == ["두 끼 먹어요", "잊은 적 없어요"]
    assert [turn["index"] for turn in view["session"]["turns"]] == list(range(6))
    assert [question["turn_index"] for question in view["session"]["asked_questions"]] == [0, 2]
    session_id = view["session"]["id"]
    assert client.post(f"/api/sessions/{session_id}/reply", json={"text": "네"}).status_code == 409

    ended = finish(client, view)
    assert (ended["state"], ended["interviewer"]) == ("completed", "박봉사")
    assert client.put(f"/api/visits/{session_id}/answers/0", json={"text": "고침"}).status_code == 409
    review = client.get(f"/api/sessions/{session_id}/interview-review").json()
    assert (review["channel"], review["can_edit"]) == ("visit", True)
    assert "두 끼 먹어요" in [row["summary"] for row in review["rows"]]
    assert [row["channel"] for row in client.get("/api/call-history").json()] == ["visit"]
    assert [row["session_id"] for row in client.get("/api/welfare/requests").json()] == [session_id]


def test_clearing_every_answer_stops_the_visit(client):
    view = visit(client)
    answer(client, view, 0, "세 끼요")
    view = answer(client, view, 0, "  ")
    assert view["session"]["turns"] == []
    assert finish(client, view)["state"] == "stopped"


def test_visit_emergency_words_alert_at_once_and_stay_open(client):
    view = visit(client)
    view = answer(client, view, 0, "가슴이 너무 아프고 숨을 못 쉬겠어")
    assert (view["emergency"]["certain"], view["emergency"]["hotline"]) == (True, "119")
    [alert] = client.get("/api/alerts").json()
    assert (alert["severity"], alert["rule_id"]) == ("urgent", "emergency.physical")
    assert (view["session"]["state"], view["session"]["ended_at"], view["session"]["extraction"]) == (
        "in_progress", None, "not_started")
    answer(client, view, 0, "가슴이 너무 아프고 숨을 못 쉬겠어")
    view = answer(client, view, 0, "이제 괜찮대요")
    assert view["emergency"] is None
    assert len(client.get("/api/alerts").json()) == 1
    assert finish(client, view)["state"] == "escalated"


def test_visit_unclear_words_ask_the_interviewer_to_check(client):
    client.app.state.service.ai_screen = lambda text: EmergencyHit("physical", Level.AMBIGUOUS, "ai", text)
    view = visit(client)
    view = answer(client, view, 2, "세상이 빙글빙글 돌아요")
    assert view["emergency"]["certain"] is False and view["emergency"]["confirm"]
    [alert] = client.get("/api/alerts").json()
    assert (alert["severity"], alert["rule_id"]) == ("watch", "emergency.physical.visit")
    report = {"category": "physical", "index": 2}
    path = f"/api/visits/{view['session']['id']}/emergency"
    assert client.post(path, json=report | {"category": "made_up"}).status_code == 422
    assert client.post(path, json=report).status_code == 200
    urgent = client.get("/api/alerts").json()[0]
    assert (urgent["severity"], urgent["evidence_quotes"]) == ("urgent", ["세상이 빙글빙글 돌아요"])


def test_reopening_a_visit_shows_its_open_emergencies_again(client):
    def waiting():
        reopened = client.get(f"/api/visits/{view['session']['id']}").json()["waiting"]
        assert visit(client)["waiting"] == reopened
        return [(notice["category"], notice["certain"], notice["index"]) for notice in reopened]

    client.app.state.service.ai_screen = lambda text: (
        EmergencyHit("physical", Level.AMBIGUOUS, "ai", text) if "빙글빙글" in text else None)
    view = visit(client)
    assert waiting() == []
    answer(client, view, 2, "세상이 빙글빙글 돌아요")
    assert waiting() == [("physical", False, 2)]
    answer(client, view, 2, "잘 지내신대요")
    assert waiting() == [("physical", False, None)]
    client.post(f"/api/visits/{view['session']['id']}/emergency", json={"category": "physical", "index": 2})
    client.post(f"/api/visits/{view['session']['id']}/emergency", json={"category": "abuse"})
    assert waiting() == [("physical", True, 2), ("abuse", True, None)]
    for alert in client.get("/api/alerts").json():
        if "abuse" not in alert["rule_id"]:
            client.patch(f"/api/alerts/{alert['id']}", json={"status": "acknowledged"})
            client.patch(f"/api/alerts/{alert['id']}", json={"status": "resolved"})
    assert waiting() == [("abuse", True, None)]
    finish(client, view)
    assert client.get(f"/api/visits/{view['session']['id']}").json()["waiting"] == []


def test_reopening_a_visit_waits_for_the_answer_being_saved(client):
    checking, release = Event(), Event()

    def screen(text):
        checking.set()
        assert release.wait(5)
        return EmergencyHit("physical", Level.CERTAIN, "ai", text)

    client.app.state.service.ai_screen = screen
    view = visit(client)
    with ThreadPoolExecutor() as pool:
        pool.submit(answer, client, view, 0, "세상이 빙글빙글 돌아요")
        assert checking.wait(5)
        reopened = pool.submit(client.get, f"/api/visits/{view['session']['id']}")
        with pytest.raises(TimeoutError):
            reopened.result(0.3)
        release.set()
        reopened = reopened.result(5).json()
    assert reopened["items"][0]["answer"] == "세상이 빙글빙글 돌아요"
    assert [notice["hotline"] for notice in reopened["waiting"]] == ["119"]


def test_an_answer_still_being_typed_keeps_one_alert(client):
    view = visit(client)
    for text in ("숨을 못 쉬", "숨을 못 쉬겠데", "숨을 못 쉬겠대요", "숨을 못 쉬겠대요"):
        assert answer(client, view, 0, text)["emergency"]["certain"] is True
    [alert] = client.get("/api/alerts").json()
    assert alert["evidence_quotes"] == ["숨을 못 쉬겠대요"]


def test_the_emergency_button_alerts_again_once_staff_have_seen_it(client):
    path = f"/api/visits/{visit(client)['session']['id']}/emergency"

    def press():
        assert client.post(path, json={"category": "physical"}).status_code == 200
        return client.get("/api/alerts").json()

    press()
    [alert] = press()
    client.patch(f"/api/alerts/{alert['id']}", json={"status": "acknowledged"})
    assert len(press()) == 2


def test_the_same_words_alert_again_after_staff_resolved_them(client):
    view = visit(client)
    answer(client, view, 0, "숨을 못 쉬겠대요")
    [alert] = client.get("/api/alerts").json()
    for status in ("acknowledged", "resolved"):
        answer(client, view, 0, "숨을 못 쉬겠대요")
        assert len(client.get("/api/alerts").json()) == 1
        assert client.patch(f"/api/alerts/{alert['id']}", json={"status": status}).status_code == 200
    report = {"category": "physical", "index": 0}
    client.post(f"/api/visits/{view['session']['id']}/emergency", json=report)
    assert sorted(row["status"] for row in client.get("/api/alerts").json()) == ["new", "resolved"]


def test_a_visit_left_open_closes_when_the_next_one_starts(client):
    checkin = client.app.state.service
    now = checkin.clock()
    checkin.clock = lambda: now - timedelta(days=2)
    old = answer(client, visit(client), 0, "두 끼 먹어요")["session"]
    checkin.clock = lambda: now - timedelta(days=1)
    answer(client, {"session": old}, 0, "한 끼 먹어요")
    checkin.clock = lambda: now
    new = visit(client)
    assert new["session"]["id"] != old["id"] and new["items"][0]["answer"] == ""
    assert visit(client)["session"]["id"] == new["session"]["id"]
    closed = client.get(f"/api/sessions/{old['id']}").json()
    assert (closed["state"], closed["extraction"]) == ("completed", "skipped")
    assert datetime.fromisoformat(closed["ended_at"]) == now - timedelta(days=1)


def test_change_rules_count_a_visit_with_an_emergency_but_not_a_call(client):
    view = visit(client)
    answer(client, view, 0, "숨을 못 쉬겠대요")
    finish(client, view)
    call = client.post("/api/sessions", json={"client_id": "c001"}).json()
    call = client.post(f"/api/sessions/{call['id']}/reply", json={"text": "숨을 못 쉬겠어요"}).json()
    assert call["state"] == "escalated"
    assert [record.session.id for record in client.app.state.service._completed("c001")] == [view["session"]["id"]]


def test_drafts_made_before_interviews_existed_stay_current(client):
    call = call_until_tip(client, "네, 부탁해요")
    client.post(f"/api/sessions/{call['id']}/end")
    day = datetime.now(KOREA_TIME).date()
    record = client.app.state.store.sessions[call["id"]]
    session = {key: value for key, value in record.session.model_dump(mode="json").items()
               if key in ("id", "client_id", "state", "started_at", "ended_at", "turns")}
    fingerprint = hashlib.sha256(json.dumps(
        {"form_version": 2, "visits": [{"session": session, "extraction": "skipped", "facts": [], "alerts": []}]},
        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    ).encode("utf-8")).hexdigest()
    assert client.app.state.draft_service._source_locked("c001", day, day)[0] == fingerprint


def test_visit_survives_a_restart(tmp_path):
    settings = Settings(dev_no_auth=True, session_db_path=tmp_path / "sessions.db")
    with TestClient(create_app(settings)) as client:
        view = answer(client, visit(client), 0, "두 끼 먹어요")
        client.put("/api/clients/c002/care-process", json={"dates": {"applied": "2026-11-02"}})
    with TestClient(create_app(settings)) as client:
        reopened = visit(client)
        assert (reopened["session"]["id"], reopened["items"]) == (view["session"]["id"], view["items"])
        rows = {row["client_id"]: row for row in client.get("/api/care-process").json()["rows"]}
        assert (rows["c002"]["dates"], rows["c002"]["sample"]) == ({"applied": "2026-11-02"}, False)


def test_ai_calls_are_not_visits(client):
    call = client.post("/api/sessions", json={"client_id": "c001"}).json()
    assert client.get(f"/api/visits/{call['id']}").status_code == 404
    assert client.post(f"/api/visits/{call['id']}/finish").status_code == 404


def test_workdays_and_months():
    assert add_workdays(date(2026, 12, 4), 1) == date(2026, 12, 7)
    assert add_workdays(date(2026, 12, 7), 4) == date(2026, 12, 11)
    assert add_months(date(2026, 11, 30), 3) == date(2027, 2, 28)


@pytest.mark.parametrize("dates,monitored,expected", [
    ({}, None, ("applied", None)),
    ({"applied": date(2026, 12, 7)}, None, ("surveyed", date(2026, 12, 11))),
    ({"applied": date(2026, 11, 2), "referred": date(2026, 11, 6)}, None, ("judged", date(2026, 12, 4))),
    ({"applied": date(2026, 11, 2), "planned": date(2026, 11, 30)}, None, ("serviced", None)),
    ({"planned": date(2026, 9, 1), "serviced": date(2026, 9, 10)}, None, ("monitoring", date(2026, 12, 1))),
    ({"planned": date(2026, 9, 1), "serviced": date(2026, 9, 10)}, date(2026, 11, 20),
     ("monitoring", date(2027, 2, 20))),
])
def test_next_step_and_due_date(dates, monitored, expected):
    result = progress({Step(step): day for step, day in dates.items()}, monitored)
    assert (result["next"], result["due"]) == expected


def test_care_process_rejects_impossible_dates_and_counts_an_approved_interview(client):
    today = datetime.now(KOREA_TIME).date()
    path = "/api/clients/c001/care-process"
    for dates in ({"applied": str(today + timedelta(days=1))},
                  {"applied": str(today), "surveyed": str(today - timedelta(days=1))}):
        assert client.put(path, json={"dates": dates}).status_code == 422
    assert client.put("/api/clients/nobody/care-process", json={"dates": {}}).status_code == 404

    def row():
        return next(row for row in client.get("/api/care-process").json()["rows"] if row["client_id"] == "c001")

    assert (row()["next"], row()["monitored"], row()["sample"]) == ("monitoring", None, True)
    view = answer(client, visit(client), 0, "두 끼 먹어요")
    session_id = finish(client, view)["id"]
    review = client.get(f"/api/sessions/{session_id}/interview-review").json()
    client.post(f"/api/sessions/{session_id}/interview-review/approve",
                json={"revision": review["revision"], "note": "", "summaries": {}})
    assert (row()["monitored"], row()["due"]) == (str(today), str(add_months(today, 3)))


def claude_with(response):
    provider = ClaudeProvider("https://example.test", "claude-test", "key", 5)
    sent = []

    def create(**kwargs):
        sent.append(kwargs)
        if isinstance(response, Exception):
            raise response
        return response

    provider.client = SimpleNamespace(messages=SimpleNamespace(create=create))
    return provider, sent


REQUEST = LLMRequest(system="규칙", messages=(ChatMessage("user", "대화"),), json_schema={
    "type": "object", "properties": {"value": {"type": "integer", "minimum": 0}}, "required": ["value"],
}, schema_name="Result")


def test_claude_provider_sends_a_schema_and_reads_text():
    text = SimpleNamespace(type="text", text='{"value": 1}')
    provider, sent = claude_with(SimpleNamespace(stop_reason="end_turn", content=[
        SimpleNamespace(type="thinking", thinking=""), text]))
    assert provider.complete(REQUEST) == '{"value": 1}'
    assert sent[0]["output_config"]["format"]["schema"]["additionalProperties"] is False
    assert sent[0]["messages"] == [{"role": "user", "content": "대화"}]


@pytest.mark.parametrize("response", [
    SimpleNamespace(stop_reason="max_tokens", content=[SimpleNamespace(type="text", text="{")]),
    SimpleNamespace(stop_reason="end_turn", content=[]),
    anthropic.AnthropicError("down"),
])
def test_claude_provider_failures_are_llm_errors(response):
    with pytest.raises(LLMError):
        claude_with(response)[0].complete(REQUEST)


def test_claude_only_sorts_finished_conversations():
    with pytest.raises(ValueError, match="LLM_API_KEY"):
        Settings(dev_no_auth=True, llm_provider="claude")
    settings = Settings(dev_no_auth=True, llm_provider="claude", llm_api_key="key")
    assert build_llm(settings, purpose="dialogue") is None
    assert build_llm(settings, purpose="extraction") is not None
