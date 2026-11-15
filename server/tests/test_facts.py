from pathlib import Path

import pytest
from pydantic import ValidationError

from app.domain.models import Fact, Session, SessionState, Speaker, Turn
from app.domain.registry import load_registry
from app.facts.checks import ExtractedFact, ExtractionResult, RejectedFact, Rejection, Screened, screen
from app.facts.extract import extract_facts
from app.io.llm import LLM, ScriptedProvider

REGISTRY = load_registry(Path(__file__).resolve().parents[2] / "data" / "domains.yaml")
SESSION = Session(id="s1", client_id="c001", state=SessionState.COMPLETED, turns=[
    Turn(index=2, speaker=Speaker.AI, text="몇 끼 드셨어요?"),
    Turn(index=3, speaker=Speaker.ELDER, text="오늘 두 끼 먹었어. 약도 먹었지."),
])
BASE = dict(domain="meal", item="meals_per_day", value=2, certainty="confirmed",
            period="today", evidence_turn=3, evidence_quote="두 끼 먹었어")


@pytest.mark.parametrize("changes, reason", [
    ({"item": "invented", "value": 100, "evidence_turn": None}, Rejection.UNKNOWN_ITEM),
    ({"value": 4, "evidence_turn": None}, Rejection.VALUE_OUT_OF_SPEC),
    ({"value": -1}, Rejection.VALUE_OUT_OF_SPEC),
    ({"value": True}, Rejection.VALUE_OUT_OF_SPEC),
    ({"value": "2"}, Rejection.VALUE_OUT_OF_SPEC),
    ({"value": None}, Rejection.VALUE_OUT_OF_SPEC),
    ({"certainty": "unconfirmed"}, Rejection.VALUE_OUT_OF_SPEC),
    ({"domain": "medication", "item": "missed_dose", "value": 1}, Rejection.VALUE_OUT_OF_SPEC),
    ({"domain": "pain", "item": "pain_level", "value": 4}, Rejection.VALUE_OUT_OF_SPEC),
    ({"domain": "pain", "item": "pain_level", "value": False}, Rejection.VALUE_OUT_OF_SPEC),
    ({"item": "appetite", "value": "좋음"}, Rejection.VALUE_OUT_OF_SPEC),
    ({"evidence_turn": None}, Rejection.EVIDENCE_MISSING),
    ({"evidence_quote": None}, Rejection.EVIDENCE_MISSING),
    ({"evidence_quote": "  "}, Rejection.EVIDENCE_MISSING),
    ({"certainty": "inferred", "evidence_turn": None}, Rejection.EVIDENCE_MISSING),
    ({"evidence_turn": 99}, Rejection.UNKNOWN_TURN),
    ({"evidence_turn": 2, "evidence_quote": "몇 끼"}, Rejection.EVIDENCE_NOT_ELDER),
    ({"evidence_quote": "세 끼 먹었어"}, Rejection.QUOTE_NOT_IN_TURN),
])
def test_first_rejection(changes, reason):
    fact = ExtractedFact(**(BASE | changes))
    assert screen([fact], SESSION, REGISTRY) == Screened([], [RejectedFact(fact, reason)])


def test_kept_fact_and_trimmed_quote():
    extracted = ExtractedFact(**(BASE | {"evidence_quote": " 두 끼 먹었어 "}))
    assert screen([extracted], SESSION, REGISTRY) == Screened([
        Fact(session_id="s1", domain="meal", item="meals_per_day", value=2,
             certainty="confirmed", period="today", evidence_turn=3, evidence_quote=" 두 끼 먹었어 ")
    ], [])


@pytest.mark.parametrize("changes, expected", [
    ({"value": 0}, 0), ({"value": 3}, 3), ({"certainty": "inferred"}, 2),
    ({"domain": "medication", "item": "missed_dose", "value": False}, False),
    ({"item": "appetite", "value": "평소보다 적음"}, "평소보다 적음"),
    ({"domain": "pain", "item": "pain_level", "value": 0}, 0),
    ({"certainty": "unconfirmed", "value": None, "evidence_turn": None, "evidence_quote": None}, None),
])
def test_valid_item_values(changes, expected):
    result = screen([ExtractedFact(**(BASE | changes))], SESSION, REGISTRY)
    assert len(result.kept) == 1
    assert result.kept[0].value == expected
    assert type(result.kept[0].value) is type(expected)
    assert result.rejected == []


def test_extracted_value_does_not_coerce_float():
    with pytest.raises(ValidationError):
        ExtractedFact(**(BASE | {"value": 2.3}))


def test_extract_catalog_and_numbered_transcript():
    provider = ScriptedProvider(['{"facts": []}'])
    assert extract_facts(LLM(provider), REGISTRY, SESSION, "추출 규칙") == ExtractionResult(facts=[])
    request = provider.requests[0]
    assert request.system == "추출 규칙"
    assert request.schema_name == "ExtractionResult"
    assert request.messages[0].content.endswith(
        "대화 기록:\n[2] AI: 몇 끼 드셨어요?\n[3] 어르신: 오늘 두 끼 먹었어. 약도 먹었지."
    )
    assert '"domain": "meal", "label": "식사"' in request.messages[0].content
    assert '"kind": "count", "key": "meals_per_day", "label": "하루 끼니 수", "unit": "끼", "min": 0, "max": 3' in request.messages[0].content
    assert '"anchors": {"0": "없음", "1": "조금", "2": "꽤 아픔", "3": "많이 아픔"}' in request.messages[0].content
    assert '"options": ["평소보다 적음", "평소와 같음", "평소보다 많음"]' in request.messages[0].content
