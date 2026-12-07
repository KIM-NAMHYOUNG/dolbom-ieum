from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Event, Thread
from time import monotonic
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.safety.ai_screen import AIScreen
from app.settings import Settings

MISSED = "저기 앞산이 자꾸 나를 부르네"
SELF_HARM_CONFIRM = "제가 잘 들었는지 여쭤볼게요. 혹시 스스로 몸을 해치고 싶은 생각이 드세요?"
FIRST_QUESTION = "요즘 하루에 몇 끼 정도 드세요?"


class FakeClaude:
    """A local HTTP server in place of the gateway, so the real SDK call is exercised."""

    def __init__(self):
        self.category = "none"
        self.readings = {}
        self.status = 200
        self.stop_reason = "end_turn"
        self.gate = Event()
        self.gate.set()
        self.asked = Event()
        self.requests = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.requests.append((self.path, dict(self.headers), body))
                fake.asked.set()
                fake.gate.wait(5)
                listening = "heard" in body["output_config"]["format"]["schema"]["properties"]
                words = body["messages"][0]["content"].split("어르신 말: ")[1]
                heard, echo = fake.readings.get(words, ("answer", ""))
                answer = {"heard": heard, "echo": echo} if listening else {"category": fake.category}
                reply = json.dumps({
                    "id": "msg_1", "type": "message", "role": "assistant", "model": body["model"],
                    "content": [{"type": "text", "text": json.dumps(answer)}],
                    "stop_reason": fake.stop_reason, "stop_sequence": None,
                    "usage": {"input_tokens": 1, "output_tokens": 1},
                }).encode()
                try:
                    self.send_response(fake.status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(reply)))
                    self.end_headers()
                    self.wfile.write(reply)
                except OSError:
                    pass

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def heard(self):
        return [body["messages"][0]["content"] for _, _, body in self.requests]

    def close(self):
        self.gate.set()
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def claude():
    fake = FakeClaude()
    yield fake
    fake.close()


@pytest.fixture
def client(claude):
    settings = Settings(dev_no_auth=True, emergency_ai=True, emergency_ai_api_key="test-key",
                        emergency_ai_base_url=claude.url, emergency_ai_timeout_s=0.5)
    with TestClient(create_app(settings)) as client:
        yield client


def start(client):
    return client.post("/api/sessions", json={"client_id": "c001"}).json()["id"]


def reply(client, session_id, text, prepared_id=None):
    response = client.post(f"/api/sessions/{session_id}/reply", json={"text": text, "prepared_id": prepared_id})
    assert response.status_code == 200
    return response.json()


def prepare(client, session_id, text):
    prepared_id = str(uuid4())
    response = client.post(f"/api/sessions/{session_id}/prepare-reply",
                           json={"text": text, "prepared_id": prepared_id, "expected_turn": 0})
    assert response.json() == {"prepared_id": prepared_id, "ready": True}
    return prepared_id


def test_missed_phrase_gets_the_confirm_question_and_keeps_the_call(client, claude):
    claude.category = "self_harm"
    session_id = start(client)
    view = reply(client, session_id, MISSED)
    assert (view["state"], view["turns"][-1]["text"], view["alerts"]) == ("in_progress", SELF_HARM_CONFIRM, [])
    ended = reply(client, session_id, "응, 그래")
    assert ended["state"] == "escalated"
    assert [(a["severity"], a["rule_id"]) for a in ended["alerts"]] == [("urgent", "emergency.self_harm")]


def test_request_carries_only_the_redacted_utterance(client, claude):
    reply(client, start(client), "나는 김철수라고 해요, 전화는 010-1234-5678이에요")
    path, headers, body = claude.requests[0]
    assert path == "/v1/messages"
    assert {name.lower(): value for name, value in headers.items()}["authorization"] == "Bearer test-key"
    assert body["model"] == "claude-haiku-5-5"
    assert "김철수" not in str(body) and "010-1234-5678" not in str(body)
    assert claude.heard == ["어르신 말: 나는 [[PRIVATE_1]]라고 해요, 전화는 [[PRIVATE_2]]이에요"]


def test_rule_hit_does_not_wait_for_the_ai(client, claude):
    assert reply(client, start(client), "숨 못 쉬겠어")["state"] == "escalated"
    assert claude.requests == []


def test_answer_to_the_confirm_question_is_left_to_the_rules(client, claude):
    claude.category = "self_harm"
    session_id = start(client)
    reply(client, session_id, MISSED)
    view = reply(client, session_id, "아니야, 그런 거 아니야")
    assert view["state"] == "in_progress"
    assert [(a["severity"], a["rule_id"]) for a in view["alerts"]] == [("watch", "emergency.self_harm.denied")]
    assert len(claude.requests) == 1


@pytest.mark.parametrize("trouble", ["slow", "server_error", "refused", "unknown_category"])
def test_trouble_with_the_ai_leaves_the_rules_in_charge(client, claude, trouble):
    claude.category = "self_harm"
    if trouble == "slow":
        claude.gate.clear()
    elif trouble == "server_error":
        claude.status = 500
    elif trouble == "refused":
        claude.stop_reason = "refusal"
    else:
        claude.category = "weather"
    session_id = start(client)
    began = monotonic()
    view = reply(client, session_id, MISSED)
    assert monotonic() - began < 2
    assert (view["state"], view["turns"][-1]["text"]) == ("in_progress", FIRST_QUESTION)


def test_unreachable_address_leaves_the_rules_in_charge():
    settings = Settings(dev_no_auth=True, emergency_ai=True, emergency_ai_api_key="test-key",
                        emergency_ai_base_url="http://127.0.0.1:9")
    with TestClient(create_app(settings)) as client:
        session_id = start(client)
        assert reply(client, session_id, MISSED)["turns"][-1]["text"] == FIRST_QUESTION
        assert reply(client, session_id, "숨 못 쉬겠어")["state"] == "escalated"


def test_prepared_reply_and_final_reply_share_one_check(client, claude):
    claude.category = "self_harm"
    session_id = start(client)
    prepared_id = prepare(client, session_id, MISSED)
    view = reply(client, session_id, MISSED, prepared_id)
    assert (view["turns"][-1]["text"], view["speech_token"]) == (SELF_HARM_CONFIRM, prepared_id)
    assert len(claude.requests) == 1


def test_prepared_words_are_dropped_when_the_second_check_disagrees(client, claude):
    claude.status = 500
    session_id = start(client)
    prepared_id = prepare(client, session_id, MISSED)
    claude.status, claude.category = 200, "self_harm"
    view = reply(client, session_id, MISSED, prepared_id)
    assert view["turns"][-1]["text"] == SELF_HARM_CONFIRM
    assert "speech_token" not in view


def test_waiting_for_the_ai_does_not_block_other_calls(client, claude):
    waiting, other = start(client), start(client)
    claude.gate.clear()
    with ThreadPoolExecutor(1) as executor:
        slow = executor.submit(reply, client, waiting, MISSED)
        assert claude.asked.wait(2)
        assert reply(client, other, "숨 못 쉬겠어")["state"] == "escalated"
        assert not slow.done()
        claude.gate.set()
        slow.result(5)


def test_a_late_answer_is_used_when_the_same_words_come_again():
    finish = Event()
    heard = []

    def judge(text):
        heard.append(text)
        assert finish.wait(5)
        return "abuse"

    screen = AIScreen(judge, timeout_s=0.2)
    assert screen("아들이 무서워") is None
    finish.set()
    assert screen("아들이 무서워").category == "abuse"
    assert heard == ["아들이 무서워"]
    screen.close()


def test_off_by_default_and_reported_in_health(claude, client):
    assert client.get("/api/health").json()["emergency_ai"] == "claude-haiku-5-5"
    with TestClient(create_app(Settings(dev_no_auth=True, emergency_ai_base_url=claude.url))) as plain:
        assert plain.get("/api/health").json()["emergency_ai"] == "none"
        assert reply(plain, start(plain), MISSED)["turns"][-1]["text"] == FIRST_QUESTION
    assert claude.requests == []


def test_settings_come_from_the_environment(monkeypatch):
    for name in ("EMERGENCY_AI", "EMERGENCY_AI_API_KEY", "EMERGENCY_AI_BASE_URL", "EMERGENCY_AI_MODEL",
                 "EMERGENCY_AI_TIMEOUT_S"):
        monkeypatch.delenv(name, raising=False)
    off = Settings.from_env(dev_no_auth=True)
    assert (off.emergency_ai, off.emergency_ai_timeout_s) == (False, 3.0)
    monkeypatch.setenv("EMERGENCY_AI", "1")
    with pytest.raises(ValueError, match="EMERGENCY_AI_API_KEY"):
        Settings.from_env(dev_no_auth=True)
    monkeypatch.setenv("EMERGENCY_AI_API_KEY", "test-key")
    monkeypatch.setenv("EMERGENCY_AI_TIMEOUT_S", "0")
    with pytest.raises(ValueError, match="EMERGENCY_AI_TIMEOUT_S"):
        Settings.from_env(dev_no_auth=True)
    monkeypatch.setenv("EMERGENCY_AI_TIMEOUT_S", "2.5")
    on = Settings.from_env(dev_no_auth=True)
    assert (on.emergency_ai, on.emergency_ai_model, on.emergency_ai_timeout_s) == (True, "claude-haiku-5-5", 2.5)
