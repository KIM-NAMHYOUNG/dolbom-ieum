import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from app.io.llm import LLM, ScriptedProvider
from app.main import create_app
from app.settings import Settings

AUTH = ("demo", "test")
GREETING = "어르신, 안녕하세요. 돌봄이음이에요. 잠깐 안부 여쭤봐도 될까요?"
QUESTIONS = [
    "요즘 하루에 몇 끼 정도 드세요?", "오늘 드셔야 할 약은 챙겨 드셨어요?",
    "지난번 통화 이후로 넘어지신 적은 없으세요?", "지난번 통화 이후로 바깥에 몇 번 나가셨어요?",
    "요즘 아프신 데는 없으세요?", "요즘 기분은 어떠세요?", "어젯밤에는 잘 주무셨어요?",
    "요즘 씻으실 때 불편한 건 없으세요?", "청소나 빨래는 하실 만하세요?",
    "이번 주에 도시락이나 요양보호사 선생님은 잘 오셨어요?", "받으시는 서비스는 마음에 드세요?",
]


@pytest.fixture
def client():
    with TestClient(create_app(Settings(demo_passcode="test"))) as client:
        client.auth = AUTH
        yield client


def start(client):
    response = client.post("/api/sessions", json={"client_id": "c001"})
    assert response.status_code == 200
    return response.json()


def reply(client, session_id, text="그냥 그래요"):
    response = client.post(f"/api/sessions/{session_id}/reply", json={"text": text})
    assert response.status_code == 200
    return response.json()


def test_contact_history_separates_reservations_from_immediate_calls(client):
    endpoint = "/api/clients/c001/calls/web"
    scheduled_for = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    booking = client.post(endpoint, json={"request_id": str(uuid4()), "scheduled_for": scheduled_for})
    immediate = client.post(endpoint, json={"request_id": str(uuid4())})
    assert booking.status_code == immediate.status_code == 200
    by_call = {row["call_id"]: row for row in client.get("/api/call-history").json()}
    scheduled = by_call[booking.json()["call"]["id"]]
    queued = by_call[immediate.json()["call"]["id"]]
    assert scheduled["state"] == "scheduled"
    assert datetime.fromisoformat(scheduled["occurred_at"]) == datetime.fromisoformat(scheduled_for)
    assert queued["state"] == "queued"
    assert scheduled["review_status"] is queued["review_status"] is None


def test_start_contract_and_offline_completion(client):
    view = start(client)
    session_id = view["id"]
    assert set(view) == {"id", "client_id", "state", "started_at", "ended_at", "turns",
                         "awaiting_reply", "alerts", "facts", "rejected_facts", "extraction", "extraction_note",
                         "asked_questions", "interviewer"}
    assert view | {"id": "session", "started_at": "time", "turns": []} == {
        "id": "session", "client_id": "c001", "state": "in_progress", "started_at": "time",
        "ended_at": None, "turns": [], "awaiting_reply": True, "alerts": [], "facts": [],
        "rejected_facts": 0, "extraction": "not_started", "extraction_note": None, "asked_questions": [],
        "interviewer": None,
    }
    assert datetime.fromisoformat(view["started_at"]).utcoffset() is not None
    assert view["turns"] == [{"index": 0, "speaker": "ai", "text": GREETING, "at": view["turns"][0]["at"]}]
    for question in QUESTIONS:
        view = reply(client, session_id, "  세 끼요  ")
        assert view["turns"][-1]["text"] == question
        assert view["turns"][-2]["text"] == "세 끼요"
        assert view["awaiting_reply"] is True
    view = reply(client, session_id)
    assert view["turns"][-1]["text"].endswith("담당 선생님께 알아봐 달라고 남겨 드릴까요?")
    view = reply(client, session_id)
    assert view["turns"][-1]["text"] == "오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?"
    view = reply(client, session_id, "없어요")
    assert (view["state"], view["awaiting_reply"], view["extraction"]) == ("completed", False, "pending")
    assert view["turns"][-1]["text"] == "이야기 나눠 주셔서 고마워요. 다음에 또 안부 여쭐게요. 편안한 하루 보내세요."
    assert datetime.fromisoformat(view["ended_at"]) >= datetime.fromisoformat(view["started_at"])
    assert [t["index"] for t in view["turns"]] == list(range(29))
    final = client.get(f"/api/sessions/{session_id}").json()
    assert (final["state"], final["facts"], final["rejected_facts"], final["extraction"], final["extraction_note"]) == (
        "completed", [], 0, "skipped", "LLM이 연결되지 않아 사실 추출을 건너뛰었어요.",
    )
    assert client.get("/api/clients/c001/sessions").json() == [final]


def test_llm_extraction_keeps_screened_facts():
    fact = dict(domain="meal", item="meals_per_day", value=2, certainty="confirmed",
                period="today", evidence_turn=3, evidence_quote="두 끼 먹었어")
    extraction = {"facts": [fact, fact | {"item": "made_up"}, fact | {"value": 9},
                             fact | {"evidence_quote": "세 끼 먹었어"}]}
    provider = ScriptedProvider(["그러셨군요. 안부 여쭐게요.", json.dumps(extraction, ensure_ascii=False)])
    with TestClient(create_app(Settings(dev_no_auth=True), LLM(provider))) as client:
        view = start(client)
        for i in range(14):
            view = reply(client, view["id"], "두 끼 먹었어" if i == 1 else "그냥 그래요")
        assert (view["state"], view["extraction"]) == ("completed", "pending")
        final = client.get(f"/api/sessions/{view['id']}").json()
        meal, *rest = final["facts"]
        assert meal == {"session_id": view["id"], **fact}
        assert [(item["domain"], item["item"], item["evidence_turn"]) for item in rest] == [
            ("medication", "missed_dose", 5), ("fall_safety", "fell", 7), ("mobility", "outings", 9),
            ("pain", "pain_level", 11), ("mood", "mood", 13), ("sleep", "sleep_quality", 15),
            ("hygiene", "bathing_difficulty", 17), ("housework", "needs_help", 19),
            ("service_use", "service_received", 21), ("service_use", "dissatisfaction", 23),
        ]
        assert all(item["value"] is None and item["certainty"] == "unconfirmed" and item["evidence_quote"] == "그냥 그래요"
                   and item["session_id"] == view["id"] for item in rest)
        assert (final["extraction"], final["extraction_note"], final["rejected_facts"]) == ("done", None, 3)
        assert provider.requests[-1].schema_name == "ExtractionResult"
        assert len(provider.requests) == 2


def test_review_fills_partial_offline_call_and_marks_remaining_items(client):
    session_id = start(client)["id"]
    reply(client, session_id, "얘기해요.")
    reply(client, session_id, "네")  # A yes to “몇 끼” prompts a clarification.
    reply(client, session_id, "요즘은 두 끼 정도 먹어요.")
    reply(client, session_id, "음... 잘 모르겠어요.")
    reply(client, session_id, "넘어진 적은 없어요.")
    assert client.post(f"/api/sessions/{session_id}/end").status_code == 200
    path = f"/api/sessions/{session_id}/interview-review"
    review = client.get(path).json()
    rows = review["rows"]
    assert len(rows) == len({row["label"] for row in rows}) == len(QUESTIONS)
    assert {row["summary"] for row in rows if row["record_status"] == "recorded"} == {
        "요즘은 두 끼 정도 먹어요.", "넘어진 적은 없어요.",
    }
    missing = {row["label"]: row for row in rows if row["record_status"] == "unrecorded"}
    assert all(row["summary"] == "미기록" and not row["editable"] for row in missing.values())
    assert missing["복약"]["answer"]["text"] == "음... 잘 모르겠어요."
    assert missing["외출"]["question"] is not None and missing["외출"]["answer"] is None
    assert missing["기분"]["question"] is missing["기분"]["answer"] is None
    edit = {"revision": review["revision"], "note": "", "summaries": {missing["복약"]["id"]: "약을 복용함"}}
    assert client.put(path, json=edit).status_code == 422
    source = next(row for row in rows if row["label"] == "하루 끼니 수")
    edit["summaries"] = {source["id"]: "하루 약 두 끼 드심"}
    saved = client.put(path, json=edit).json()
    assert next(row for row in saved["rows"] if row["id"] == source["id"])["summary"] == "하루 약 두 끼 드심"
    approved = client.post(path + "/approve", json={**edit, "revision": saved["revision"]}).json()
    assert approved["status"] == "approved"
    assert {row["label"]: row["record_status"] for row in approved["rows"]} == {
        row["label"]: row["record_status"] for row in rows}


def test_zero_and_negative_facts_are_recorded(client):
    from app.domain.models import Fact

    session_id = start(client)["id"]
    reply(client, session_id, "네.")
    reply(client, session_id, "오늘은 한 끼도 안 먹었어요.")
    reply(client, session_id, "약을 빠뜨린 적 없어요.")
    client.post(f"/api/sessions/{session_id}/end")
    store = client.app.state.call_service.checkin.store
    with store.lock:
        record = store.sessions[session_id]
        record.facts = [
            Fact(session_id=session_id, domain=domain, item=item, value=value, certainty="confirmed", period="today",
                 evidence_turn=index, evidence_quote=record.session.turns[index].text)
            for domain, item, value, index in [
                ("meal", "meals_per_day", 0, 3), ("medication", "missed_dose", False, 5),
            ]
        ]
        record.asked_items = {}  # Recover direct question/answer pairs from older sessions.
    rows = client.get(f"/api/sessions/{session_id}/interview-review").json()["rows"]
    recorded = [(row["label"], row["summary"]) for row in rows if row["record_status"] == "recorded"]
    assert recorded == [("하루 끼니 수", "0끼"), ("복약", "복약 누락 없음")]


def test_legacy_approved_review_uses_frozen_wording_and_evidence(client):
    from app.domain.models import InterviewReview

    session_id = start(client)["id"]
    reply(client, session_id, "물어보세요.")
    reply(client, session_id, "두 끼 먹어요.")
    reply(client, session_id, "기억 안 나요.")
    client.post(f"/api/sessions/{session_id}/end")
    path = f"/api/sessions/{session_id}/interview-review"
    rows = client.get(path).json()["rows"][:2]
    for row in rows:
        del row["record_status"]
        row["editable"] = False
    rows[0]["summary"] = "담당자 확인 · 하루 두 끼"
    rows[1]["summary"] = "확인 필요"
    store = client.app.state.call_service.checkin.store
    with store.lock:
        record = store.sessions[session_id]
        record.interview_review = InterviewReview(version=1, status="approved", note="검토 완료",
                                                  summaries={}, approved_rows=rows)
    review = client.get(path).json()
    assert review["note"] == "검토 완료" and not review["can_edit"]
    assert [(r["summary"], r["record_status"]) for r in review["rows"]] == [
        ("담당자 확인 · 하루 두 끼", "recorded"), ("미기록", "unrecorded")]
    assert record.interview_review.approved_rows[1].summary == "확인 필요"


def test_partly_answered_then_silent_call_can_restore_a_cleared_summary(client):
    session_id = start(client)["id"]
    reply(client, session_id, "네.")
    reply(client, session_id, "하루에 두 끼 먹어요.")
    for _ in range(2):
        response = client.post(f"/api/sessions/{session_id}/no-response")
        assert response.status_code == 200
    assert response.json()["state"] == "no_answer"
    path = f"/api/sessions/{session_id}/interview-review"
    review = client.get(path).json()
    assert review["can_edit"]
    meal = next(row for row in review["rows"] if row["record_status"] == "recorded")
    body = {"note": "", "summaries": {meal["id"]: "미기록"}, "revision": review["revision"]}
    cleared = client.put(path, json=body).json()
    assert cleared["can_edit"] and all(r["record_status"] == "unrecorded" for r in cleared["rows"])
    assert next(r for r in cleared["rows"] if r["id"] == meal["id"])["editable"]
    body.update(revision=cleared["revision"], summaries={meal["id"]: "두 끼 먹는다고 답함"})
    restored = client.post(path + "/approve", json=body).json()
    assert [(r["label"], r["summary"]) for r in restored["rows"] if r["record_status"] == "recorded"] == [
        ("하루 끼니 수", "두 끼 먹는다고 답함")]


def test_real_but_unknown_answer_can_be_reviewed_with_every_item_unrecorded(client):
    no_interview = start(client)["id"]
    client.post(f"/api/sessions/{no_interview}/end")
    session_id = start(client)["id"]
    reply(client, session_id, "네.")
    reply(client, session_id, "잘 모르겠어요.")
    client.post(f"/api/sessions/{session_id}/end")
    history = {entry["session_id"]: entry for entry in client.get("/api/call-history").json()}
    assert history[no_interview]["review_status"] is None
    assert history[session_id]["review_status"] == "pending"
    path = f"/api/sessions/{session_id}/interview-review"
    view = client.get(path).json()
    assert view["can_edit"] and all(row["summary"] == "미기록" for row in view["rows"])
    assert [row["answer"]["text"] for row in view["rows"] if row["answer"]] == ["잘 모르겠어요."]
    body = {"note": "질문에 잘 모르겠다고 답하심", "summaries": {}, "revision": view["revision"]}
    saved = client.put(path, json=body).json()
    approved = client.post(path + "/approve", json={**body, "revision": saved["revision"]}).json()
    assert approved["status"] == "approved" and not approved["can_edit"]
    assert all(row["record_status"] == "unrecorded" for row in approved["rows"])


def test_emergency_alert_and_end_conflict(client):
    view = start(client)
    session_id = view["id"]
    view = reply(client, session_id, "숨을 못 쉬겠어")
    assert (view["state"], view["awaiting_reply"]) == ("escalated", False)
    assert view["turns"][-1]["text"] == (
        "지금 많이 위험하실 수 있어요. 바로 119에 전화하세요. 전화가 어려우시면 큰 소리로 주변에 도움을 청하세요. 이 내용은 담당 선생님 화면에도 남겨 둘게요."
    )
    assert view["alerts"] == [{
        "id": view["alerts"][0]["id"], "client_id": "c001", "session_id": session_id,
        "severity": "urgent", "source": "emergency_rule", "rule_id": "emergency.physical",
        "evidence_quotes": ["숨을 못 쉬겠어"], "status": "new",
    }]
    assert client.get("/api/alerts").json() == view["alerts"]
    assert client.get("/api/alerts?client_id=c001").json() == view["alerts"]
    assert client.get("/api/alerts?client_id=missing").json() == []
    assert client.post(f"/api/sessions/{session_id}/reply", json={"text": "그래요"}).status_code == 409
    assert client.post(f"/api/sessions/{session_id}/no-response").status_code == 409
    assert len(client.get(f"/api/sessions/{session_id}").json()["turns"]) == 3


def test_two_silences_create_watch_alert(client):
    view = start(client)
    path = f"/api/sessions/{view['id']}/no-response"
    first = client.post(path).json()
    assert first["state"] == "in_progress"
    assert first["turns"][-1]["text"] == "제 말 잘 들리세요? " + GREETING
    second = client.post(path).json()
    assert (second["state"], second["awaiting_reply"]) == ("no_answer", False)
    assert second["turns"][-1]["text"] == "대답이 없으셔서 오늘은 여기서 마칠게요. 다음에 다시 안부 여쭐게요."
    assert second["alerts"] == [{
        "id": second["alerts"][0]["id"], "client_id": "c001", "session_id": view["id"],
        "severity": "watch", "source": "no_answer", "rule_id": "no_answer",
        "evidence_quotes": [], "status": "new",
    }]


def test_ambiguous_denial_and_unanswered_confirmation(client):
    view = start(client)
    view = reply(client, view["id"], "가슴이 답답해")
    assert view["turns"][-1]["text"] == "제가 잘 들었는지 여쭤볼게요. 지금 숨쉬기 힘들거나, 쓰러질 만큼 몸이 많이 안 좋으세요?"
    view = reply(client, view["id"], "아니 괜찮아")
    assert view["turns"][-1]["text"] == "다행이에요. 요즘 하루에 몇 끼 정도 드세요?"
    assert view["state"] == "in_progress"
    view = reply(client, view["id"], "가슴이 답답해")
    view = client.post(f"/api/sessions/{view['id']}/no-response").json()
    unanswered = next(alert for alert in view["alerts"] if alert["rule_id"] == "emergency.physical.unanswered")
    assert view["state"] == "escalated"
    assert unanswered["evidence_quotes"] == ["가슴이 답답해"]
    assert any(alert["rule_id"] == "emergency.physical.denied" for alert in view["alerts"])


def test_negated_reassurance_after_confirmation_escalates(client):
    view = start(client)
    reply(client, view["id"], "가슴이 답답해")
    view = reply(client, view["id"], "괜찮지 않아요")
    assert (view["state"], view["alerts"][0]["severity"], view["alerts"][0]["rule_id"]) == (
        "escalated", "urgent", "emergency.physical",
    )
    assert "119" in view["turns"][-1]["text"]


def test_recent_sessions_and_alerts(client):
    older = start(client)
    newer = start(client)
    first_alert = reply(client, newer["id"], "숨 못 쉬겠어")["alerts"][0]
    last_alert = reply(client, older["id"], "죽고 싶어")["alerts"][0]
    assert [v["id"] for v in client.get("/api/clients/c001/sessions").json()] == [newer["id"], older["id"]]
    assert client.get("/api/alerts").json() == [last_alert, first_alert]


@pytest.mark.parametrize("method, path, body", [
    ("get", "/api/sessions/missing", None),
    ("post", "/api/sessions/missing/reply", {"text": "그래요"}),
    ("post", "/api/sessions/missing/no-response", None),
    ("post", "/api/sessions", {"client_id": "missing"}),
    ("get", "/api/clients/missing/sessions", None),
])
def test_not_found(client, method, path, body):
    assert client.request(method, path, json=body).status_code == 404


@pytest.mark.parametrize("body", [{"text": ""}, {"text": "  \n "}, {"text": "가" * 501}, {"text": 12}, {}])
def test_reply_validation(client, body):
    view = start(client)
    assert client.post(f"/api/sessions/{view['id']}/reply", json=body).status_code == 422
    assert len(client.get(f"/api/sessions/{view['id']}").json()["turns"]) == 1


def test_reply_length_is_after_strip(client):
    view = start(client)
    result = reply(client, view["id"], "  " + "가" * 500 + "  ")
    assert result["turns"][-2]["text"] == "가" * 500


@pytest.mark.parametrize("method, path, body", [
    ("get", "/api/domains", None), ("get", "/api/clients", None),
    ("get", "/api/clients/c001/sessions", None), ("post", "/api/sessions", {"client_id": "c001"}),
    ("get", "/api/sessions/missing", None), ("post", "/api/sessions/missing/reply", {"text": "안녕"}),
    ("post", "/api/sessions/missing/no-response", None), ("get", "/api/alerts", None),
])
def test_new_routes_require_passcode(client, method, path, body):
    assert client.request(method, path, json=body, auth=None).status_code == 401


def test_domains_and_clients(client):
    domains = client.get("/api/domains").json()
    assert [d["id"] for d in domains] == ["meal", "medication", "mobility", "pain", "mood", "sleep",
                                          "hygiene", "housework", "service_use", "fall_safety"]
    assert domains[0]["items"] == [
        {"kind": "count", "key": "meals_per_day", "label": "하루 끼니 수", "unit": "끼", "min": 0, "max": 3},
        {"kind": "choice", "key": "appetite", "label": "입맛", "options": ["평소보다 적음", "평소와 같음", "평소보다 많음"]},
    ]
    assert client.get("/api/clients").json()[0]["client"]["id"] == "c001"
    assert client.get("/api/clients/c001/sessions").json() == []


@pytest.mark.parametrize("has_elder, responses, status, note", [
    (True, [], "failed", "사실 추출에 실패했어요."),
    (True, ["not json"], "failed", "사실 추출에 실패했어요."),
    (False, [], "skipped", "어르신 발화가 없어 정리할 내용이 없어요."),
])
def test_extraction_failure_and_no_elder(has_elder, responses, status, note):
    provider = ScriptedProvider(responses)
    with TestClient(create_app(Settings(dev_no_auth=True), LLM(provider))) as client:
        view = start(client)
        if has_elder:
            view = reply(client, view["id"], "숨 못 쉬겠어")
        else:
            for _ in range(2):
                view = client.post(f"/api/sessions/{view['id']}/no-response").json()
        final = client.get(f"/api/sessions/{view['id']}").json()
        assert (final["extraction"], final["extraction_note"], final["facts"]) == (status, note, [])
        assert len(provider.requests) == (1 if has_elder else 0)
