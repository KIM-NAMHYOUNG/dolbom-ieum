from concurrent.futures import ThreadPoolExecutor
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


def make_service(llm=None):
    lexicon = Lexicon.load(DATA / "safety" / "lexicon.yaml")
    ids = count(1)
    return CheckinService(
        Store.load(DATA / "plans"), load_registry(DATA / "domains.yaml"), lexicon,
        TemplatePhraser(lexicon), llm, "추출 규칙", 2,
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
        "extraction": "not_started", "extraction_note": None,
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
