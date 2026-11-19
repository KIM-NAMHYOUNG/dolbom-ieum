from collections.abc import Sequence
from datetime import date, datetime
from unicodedata import normalize

from app.domain.changes import KOREA_TIME
from app.domain.models import (
    Alert,
    AlertSource,
    Certainty,
    DomainId,
    DraftContent,
    DraftEvidence,
    DraftField,
    DraftFollowUp,
    DraftNote,
    DraftSentence,
    Fact,
    ItemSpec,
    ObservationPeriod,
    Session,
    Speaker,
    Turn,
)
from app.domain.registry import Registry

_EMPTY_SECTION = {
    DraftField.SERVICE_USE: "선택한 기간에 확인된 서비스 이용 기록이 없습니다.",
    DraftField.SATISFACTION: "선택한 기간에 확인된 서비스 만족도 응답이 없습니다.",
    DraftField.CONDITION_CHANGE: "선택한 기간에 확인된 상태 관찰 기록이 없습니다.",
    DraftField.PLAN_REVIEW: "선택한 기간에 근거가 확인된 변화 알림이 없으며, 지원계획 변경 여부는 담당자가 판단합니다.",
    DraftField.OVERALL_OPINION: "별도로 작성된 담당자 종합의견이 없습니다.",
}


def observation_date(at: datetime) -> date:
    return at.astimezone(KOREA_TIME).date() if at.tzinfo else at.date()


def _evidence(session: Session, fact_index: int, fact: Fact, turn: Turn | None) -> DraftEvidence | None:
    quote = (fact.evidence_quote or "").strip()
    if turn is None or turn.speaker != Speaker.ELDER or not quote or quote not in turn.text:
        return None
    at = turn.at or session.ended_at or session.started_at
    if at is None:
        return None
    return DraftEvidence(
        session_id=session.id,
        fact_index=fact_index,
        turn_index=turn.index,
        quote=quote,
        turn_text=turn.text,
        observed_on=observation_date(at),
    )


def _field(fact: Fact) -> DraftField:
    if fact.domain == DomainId.SERVICE_USE:
        return DraftField.SATISFACTION if fact.item == "dissatisfaction" else DraftField.SERVICE_USE
    return DraftField.CONDITION_CHANGE


def _value_particle(value: str) -> str:
    text = normalize("NFC", value).strip()
    if text and "가" <= text[-1] <= "힣":
        final_consonant = (ord(text[-1]) - ord("가")) % 28
        return "로" if final_consonant in (0, 8) else "으로"
    return "로"


def format_fact_value(item: ItemSpec, fact: Fact) -> str:
    value = str(fact.value)
    if item.kind == "count":
        value = f"{value}{item.unit}"
    elif item.kind == "scale" and type(fact.value) is int:
        value = item.anchors.get(fact.value, value)
    elif item.kind == "bool":
        value = "예" if fact.value else "아니요"
    return value


def _describe(item: ItemSpec, fact: Fact, evidence: DraftEvidence) -> str:
    value = format_fact_value(item, fact)
    period = "당일" if fact.period == ObservationPeriod.TODAY else "직전 안부 이후"
    status = "확인됨" if fact.certainty == Certainty.CONFIRMED else "추정됨"
    return f"{evidence.observed_on} 안부에서 {period} ‘{item.label}’ 항목은 ‘{value}’{_value_particle(value)} {status}."


def _alert_evidence(alert: Alert, candidates: list[DraftEvidence]) -> list[DraftEvidence]:
    # Each alert quote has a position in the original decision sequence. Match from
    # the most recent visit so that repeated wording can link to distinct turns.
    matched: list[DraftEvidence] = []
    matched_sessions: set[str] = set()
    end = len(candidates)
    for quote in reversed(alert.evidence_quotes):
        for index in range(end - 1, -1, -1):
            candidate = candidates[index]
            if candidate.quote == quote.strip() and candidate.session_id not in matched_sessions:
                matched.append(candidate)
                matched_sessions.add(candidate.session_id)
                end = index
                break
        else:
            return []
    if not matched or matched[0].session_id != alert.session_id:
        return []
    return list(reversed(matched))


def build_draft_content(
    registry: Registry,
    visits: Sequence[tuple[Session, list[Fact], list[Alert]]],
) -> DraftContent:
    """Compile screened visits in chronological order without generating clinical decisions."""
    fields: dict[DraftField, list[DraftSentence]] = {field: [] for field in DraftField}
    inferences: list[DraftNote] = []
    pending: set[tuple[DomainId, str, ObservationPeriod]] = set()
    confirmed: dict[tuple[DomainId, str], list[DraftEvidence]] = {}
    items = {(domain.id, item.key): item for domain in registry.values() for item in domain.items}
    rule_items = {
        rule.id: (domain.id, rule.item)
        for domain in registry.values()
        for rule in domain.rules
    }
    for session, facts, alerts in visits:
        turns = {turn.index: turn for turn in session.turns}
        described = set()
        for index, fact in sorted(enumerate(facts), key=lambda entry: (
            entry[1].evidence_turn if entry[1].evidence_turn is not None else -1,
            entry[1].certainty == Certainty.UNCONFIRMED,
        )):
            key = (fact.domain, fact.item)
            item = items.get(key)
            if item is None or fact.session_id != session.id or fact.period == ObservationPeriod.EARLIER:
                continue
            if fact.certainty == Certainty.UNCONFIRMED:
                pending.add((*key, fact.period))
                continue
            evidence = _evidence(session, index, fact, turns.get(fact.evidence_turn))
            if evidence is None:
                continue
            description_key = (key, fact.certainty, fact.period, fact.value, evidence.quote)
            if description_key in described:
                continue
            described.add(description_key)
            text = _describe(item, fact, evidence)
            if fact.certainty == Certainty.INFERRED:
                inferences.append(DraftNote(text=text, fact_refs=[evidence]))
                continue
            pending.discard((*key, fact.period))
            confirmed.setdefault(key, []).append(evidence)
            field = _field(fact)
            fields[field].append(DraftSentence(
                id=f"fact:{session.id}:{index}", field=field, text=text, fact_refs=[evidence],
            ))
        for alert in alerts:
            key = rule_items.get(alert.rule_id)
            if alert.source != AlertSource.CHANGE_RULE or alert.session_id != session.id or key is None:
                continue
            sources = _alert_evidence(alert, confirmed.get(key, []))
            if not sources:
                continue
            item = items[key]
            text = f"‘{item.label}’ 변화 알림을 근거로 지원계획 변경 여부를 담당자 검토 항목에 기록했습니다."
            fields[DraftField.PLAN_REVIEW].append(DraftSentence(
                id=f"alert:{alert.id}", field=DraftField.PLAN_REVIEW, text=text, fact_refs=sources,
            ))

    followups = []
    for domain in registry.values():
        unresolved = [item.key for item in domain.items if any(
            key[:2] == (domain.id, item.key) for key in pending
        )]
        for item in unresolved:
            question = next((question for question in domain.questions
                             if domain.question_items.get(question) == item), domain.questions[0])
            followups.append(DraftFollowUp(domain=domain.id, question=question, items=[item]))

    for field, statements in fields.items():
        if not statements:
            statements.append(DraftSentence(id=f"empty:{field}", field=field, text=_EMPTY_SECTION[field], fact_refs=[]))
    return DraftContent(
        sentences=[sentence for statements in fields.values() for sentence in statements],
        inferences=inferences,
        followups=followups,
    )
