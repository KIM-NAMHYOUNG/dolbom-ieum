from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import datetime, timezone
from itertools import count
from pathlib import Path
from threading import Event

from app.dialogue.phrasing import TemplatePhraser
from app.dialogue.service import CheckinService
from app.domain.registry import load_registry
from app.io.llm import LLM, ScriptedProvider
from app.safety.emergency import Lexicon
from app.store import Store

DATA = Path(__file__).resolve().parents[2] / "data"


def make_service(llm=None, wrap_phraser=lambda phraser: phraser):
    lexicon = Lexicon.load(DATA / "safety" / "lexicon.yaml")
    ids = count(1)
    return CheckinService(
        Store.load(DATA / "plans"), load_registry(DATA / "domains.yaml"), lexicon,
        wrap_phraser(TemplatePhraser(lexicon)), llm, "추출 규칙", 2,
        lambda: datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc), lambda: f"id{next(ids)}",
    )


def test_service_timestamps_alert_and_phrasing_sources():
    service = make_service()
    assert service.start("c001") == {
        "id": "id1", "client_id": "c001", "state": "in_progress",
        "started_at": "2026-11-10T00:00:00Z", "ended_at": None,
        "turns": [{"index": 0, "speaker": "ai", "text": "어르신, 안녕하세요. 돌봄이음이에요. 잠깐 안부 여쭤봐도 될까요?",
                   "at": "2026-11-10T00:00:00Z"}],
        "awaiting_reply": True, "alerts": [], "facts": [], "rejected_facts": 0,
        "extraction": "not_started", "extraction_note": None, "asked_questions": [], "interviewer": None,
    }
    ended = service.reply("id1", "숨 못 쉬겠어")
    assert (ended["state"], ended["ended_at"], ended["extraction"]) == ("escalated", "2026-11-10T00:00:00Z", "pending")
    assert ended["alerts"] == [{"id": "id2", "client_id": "c001", "session_id": "id1",
                                "severity": "urgent", "source": "emergency_rule",
                                "rule_id": "emergency.physical", "evidence_quotes": ["숨 못 쉬겠어"], "status": "new"}]
    with service.store.lock:
        assert service.store.sessions["id1"].phrasing_sources == {0: "template", 2: "fixed"}
    service.run_extraction("id1")
    assert (service.view("id1")["extraction"], service.view("id1")["extraction_note"]) == (
        "skipped", "LLM이 연결되지 않아 사실 추출을 건너뛰었어요.",
    )


def test_template_call_prepares_the_exact_next_spoken_question():
    service = make_service()
    scheduled = []
    service.on_prompt = scheduled.append
    session = service.start("c001")
    first = service.reply(session["id"], "네")["turns"][-1]["text"]
    second = service.reply(session["id"], "세 끼 먹었어요")["turns"][-1]["text"]
    assert scheduled[:2] == [(first,), (second,)]


def test_concurrent_extraction_runs_once_and_pending_view_is_readable():
    started = Event()
    finish = Event()

    def completion(request):
        started.set()
        assert finish.wait(5)
        return '{"facts":[]}'

    provider = ScriptedProvider([completion])
    service = make_service(LLM(provider))
    service.start("c001")
    service.run_extraction("id1")
    assert service.view("id1")["extraction"] == "not_started"
    service.reply("id1", "숨 못 쉬겠어")
    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(service.run_extraction, "id1")
        try:
            assert started.wait(5)
            assert service.view("id1")["extraction"] == "pending"
            service.run_extraction("id1")
            assert len(provider.requests) == 1
        finally:
            finish.set()
        future.result(timeout=5)
    service.run_extraction("id1")
    final = service.view("id1")
    assert (final["extraction"], final["facts"], final["rejected_facts"], final["extraction_note"]) == ("done", [], 0, None)
    assert len(provider.requests) == 1


class GatedPhraser:
    def __init__(self, inner, gate_text):
        self.inner = inner
        self.gate_text = gate_text
        self.entered = Event()
        self.release = Event()

    def phrase(self, say, turns):
        if turns and turns[-1].text == self.gate_text and not self.release.is_set():
            self.entered.set()
            assert self.release.wait(5)
        return self.inner.phrase(say, turns)


def test_slow_phrasing_blocks_only_its_own_session():
    gate = None

    def wrap(phraser):
        nonlocal gate
        gate = GatedPhraser(phraser, "천천히 말할게")
        return gate

    service = make_service(wrap_phraser=wrap)
    slow = service.start("c001")["id"]
    service.reply(slow, "네")
    other = service.start("c001")["id"]
    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(service.reply, slow, "천천히 말할게")
        try:
            assert gate.entered.wait(5)
            assert service.reply(other, "숨 못 쉬겠어")["state"] == "escalated"
            assert service.view(slow)["turns"][-1]["text"] == "천천히 말할게"
            second = executor.submit(service.reply, slow, "밥은 먹었어")
            try:
                second.result(timeout=0.2)
                raise AssertionError("second reply to the same session ran before the first finished")
            except TimeoutError:
                pass
        finally:
            gate.release.set()
        first.result(timeout=5)
        second.result(timeout=5)
    turns = service.view(slow)["turns"]
    assert [(t["index"], t["speaker"]) for t in turns[3:]] == [
        (3, "elder"), (4, "ai"), (5, "elder"), (6, "ai"),
    ]
    assert (turns[3]["text"], turns[5]["text"]) == ("천천히 말할게", "밥은 먹었어")
