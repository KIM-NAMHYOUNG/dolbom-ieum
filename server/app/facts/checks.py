from dataclasses import dataclass
from enum import StrEnum

from pydantic import StrictBool, StrictInt, StrictStr

from app.domain.answers import is_uncertain_answer
from app.domain.models import Certainty, DomainId, Fact, ObservationPeriod, Session, Speaker, Strict
from app.domain.registry import Registry


class ExtractedFact(Strict):
    domain: DomainId
    item: str
    value: StrictInt | StrictBool | StrictStr | None
    certainty: Certainty
    period: ObservationPeriod
    evidence_turn: int | None
    evidence_quote: str | None


class ExtractionResult(Strict):
    facts: list[ExtractedFact]


class Rejection(StrEnum):
    UNKNOWN_ITEM = "unknown_item"
    VALUE_OUT_OF_SPEC = "value_out_of_spec"
    EVIDENCE_MISSING = "evidence_missing"
    UNKNOWN_TURN = "unknown_turn"
    EVIDENCE_NOT_ELDER = "evidence_not_elder"
    QUOTE_NOT_IN_TURN = "quote_not_in_turn"
    EVIDENCE_UNCERTAIN = "evidence_uncertain"


@dataclass(frozen=True)
class RejectedFact:
    fact: ExtractedFact
    reason: Rejection


@dataclass(frozen=True)
class Screened:
    kept: list[Fact]
    rejected: list[RejectedFact]


def rejection(fact: ExtractedFact, session: Session, registry: Registry) -> Rejection | None:
    item = next((i for i in registry[fact.domain].items if i.key == fact.item), None)
    if item is None:
        return Rejection.UNKNOWN_ITEM
    value = fact.value
    if fact.certainty == Certainty.UNCONFIRMED:
        valid = value is None
    elif value is None:
        valid = False
    elif item.kind in ("count", "scale"):
        valid = type(value) is int and item.min <= value <= item.max
    elif item.kind == "bool":
        valid = type(value) is bool
    else:
        valid = isinstance(value, str) and value in item.options
    if not valid:
        return Rejection.VALUE_OUT_OF_SPEC
    quote = (fact.evidence_quote or "").strip()
    if quote and fact.evidence_turn is None:
        return Rejection.EVIDENCE_MISSING
    if fact.certainty != Certainty.UNCONFIRMED and (fact.evidence_turn is None or not quote):
        return Rejection.EVIDENCE_MISSING
    if fact.evidence_turn is not None:
        turn = next((t for t in session.turns if t.index == fact.evidence_turn), None)
        if turn is None:
            return Rejection.UNKNOWN_TURN
        if turn.speaker != Speaker.ELDER:
            return Rejection.EVIDENCE_NOT_ELDER
        if not quote or quote not in turn.text:
            return Rejection.QUOTE_NOT_IN_TURN
        if fact.certainty != Certainty.UNCONFIRMED and is_uncertain_answer(quote):
            return Rejection.EVIDENCE_UNCERTAIN
    return None


def screen(facts: list[ExtractedFact], session: Session, registry: Registry) -> Screened:
    kept = []
    rejected = []
    for fact in facts:
        reason = rejection(fact, session, registry)
        if reason is None:
            kept.append(Fact(session_id=session.id, **fact.model_dump()))
        else:
            rejected.append(RejectedFact(fact, reason))
    return Screened(kept, rejected)
