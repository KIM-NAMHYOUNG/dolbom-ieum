"""Per-conversation staff wording. Source turns and screened facts are never edited here."""

import hashlib
import json
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, StringConstraints

from app.api import invoke
from app.dialogue.service import CheckinService
from app.domain.answers import conversation_intent, is_instruction_answer
from app.domain.drafting import format_fact_value
from app.domain.models import (
    Certainty, DraftStatus, InterviewReview, InterviewRow, ObservationPeriod, SessionState, Speaker, Strict,
)
from app.domain.registry import Registry
from app.facts.extract import legacy_questions
from app.store import SessionRecord

router = APIRouter(prefix="/api", tags=["interview review"])
Summary = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]

# Topics for the review table; the registry's coding labels are used by extraction.
_REVIEW_LABELS = {
    "needs_help": "가사활동",
    "bathing_difficulty": "개인위생",
    "outings": "외출",
    "missed_dose": "복약",
    "lonely": "외로움",
    "service_received": "서비스 수령 여부",
    "dissatisfaction": "서비스 만족도",
    "fell": "낙상 여부",
    "near_fall": "낙상 직전 경험",
    "walking_difficulty": "보행",
}

# Keep the direction of each coded observation explicit alongside its neutral topic.
_BOOL_SUMMARIES = {
    "needs_help": ("가사 도움 필요함", "가사 도움이 필요하지 않음"),
    "bathing_difficulty": ("씻을 때 어려움 있음", "씻을 때 어려움 없음"),
    "missed_dose": ("복약 누락 있음", "복약 누락 없음"),
    "lonely": ("외로움을 느낌", "외로움을 느끼지 않음"),
    "service_received": ("연계 서비스를 받음", "연계 서비스를 받지 않음"),
    "fell": ("낙상 경험 있음", "낙상 경험 없음"),
    "near_fall": ("넘어질 뻔한 경험 있음", "넘어질 뻔한 경험 없음"),
}


class ReviewEdit(Strict):
    revision: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
    note: str = Field(max_length=4000)
    summaries: dict[str, Summary] = Field(max_length=300)


def _digest(value) -> str:
    payload = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()


def _source_rows(record: SessionRecord, registry: Registry) -> list[InterviewRow]:
    session = record.session
    turns = {turn.index: turn for turn in session.turns}
    asked = record.asked_items or legacy_questions(registry, session)
    catalog = {(domain.id, item.key): item for domain in registry.values() for item in domain.items}
    rows: dict[str, InterviewRow] = {}
    linked = set()
    asked_keys = {(item.domain, item.item) for item in asked.values()}
    for fact in record.facts:
        key = (fact.domain, fact.item)
        item = catalog.get(key)
        if item is None or fact.session_id != session.id:
            continue
        answer = turns.get(fact.evidence_turn)
        quote = (fact.evidence_quote or "").strip()
        if not (answer and answer.speaker == Speaker.ELDER and quote and quote in answer.text):
            answer = None
        if answer is None and key in asked_keys:
            # Below, use the real question/response pair, without assigning it an ungrounded value.
            continue
        question = turns.get(answer.index - 1) if answer else None
        if question is not None and question.speaker != Speaker.AI:
            question = None
        summary = "확인 필요"
        if answer and fact.value is not None and fact.certainty != Certainty.UNCONFIRMED:
            if type(fact.value) is bool and item.key in _BOOL_SUMMARIES:
                positive, negative = _BOOL_SUMMARIES[item.key]
                summary = positive if fact.value else negative
            else:
                summary = format_fact_value(item, fact)
            if fact.certainty == Certainty.INFERRED:
                summary += " (추정)"
            if fact.period == ObservationPeriod.EARLIER:
                summary = "과거 상태 · " + summary
        if question is not None:
            linked.add((key, question.index))
        # A corrected or re-extracted fact must never inherit an edit to a different observation.
        row_id = "f-" + _digest(fact.model_dump(mode="json"))
        rows[row_id] = InterviewRow(id=row_id, label=_REVIEW_LABELS.get(item.key, item.label), summary=summary,
                                    question=question, answer=answer, editable=answer is not None)

    for index, entry in sorted(asked.items()):
        key = (entry.domain, entry.item)
        item, question = catalog.get(key), turns.get(index)
        if item is None or question is None or question.speaker != Speaker.AI or (key, index) in linked:
            continue
        answer = turns.get(index + 1)
        if (answer is None or answer.speaker != Speaker.ELDER or conversation_intent(answer.text)
                or is_instruction_answer(answer.text)):
            answer = None
        # Without a structured fact, only repeat the person's own words; do not interpret them.
        row_id = f"q-{index}-{entry.domain.value}-{entry.item}"
        rows[row_id] = InterviewRow(id=row_id, label=_REVIEW_LABELS.get(item.key, item.label),
                                    summary=answer.text if answer else "답변 미확인",
                                    question=question, answer=answer, editable=answer is not None)
    return sorted(rows.values(), key=lambda r: (r.answer or r.question).index
                  if (r.answer or r.question) else float("inf"))


def _read_only_reason(record: SessionRecord, rows: list[InterviewRow]) -> str | None:
    if record.interview_review and record.interview_review.status == DraftStatus.APPROVED:
        return "승인된 면담 기록입니다."
    if record.session.state == SessionState.NO_ANSWER:
        return "응답이 없어 검토할 면담 내용이 없습니다."
    if record.session.state not in (SessionState.COMPLETED, SessionState.ESCALATED):
        return "통화가 끝난 뒤 면담 기록을 검토할 수 있습니다."
    if record.extraction == "pending" or record.extracting:
        return "통화 내용을 정리하고 있습니다. 잠시 후 다시 확인해 주세요."
    if not any(row.answer is not None for row in rows):
        return "이 통화에는 면담 항목에 연결된 답변이 없습니다."
    return None


def list_review_status(record: SessionRecord, registry: Registry) -> Literal["pending", "draft", "approved"] | None:
    if record.interview_review:
        return record.interview_review.status.value
    if record.session.state not in (SessionState.COMPLETED, SessionState.ESCALATED):
        return None
    return "pending" if _read_only_reason(record, _source_rows(record, registry)) is None else None


def _view(checkin: CheckinService, record: SessionRecord, channel):
    saved = record.interview_review
    if saved and saved.approved_rows is not None:
        rows = saved.approved_rows
    else:
        rows = _source_rows(record, checkin.registry)
        if saved:
            rows = [row.model_copy(update={"summary": saved.summaries[row.id]})
                    if row.id in saved.summaries else row for row in rows]
    reason = _read_only_reason(record, rows)
    plan = checkin.store.plans.get(record.session.client_id)
    version = saved.version if saved else 0
    revision = _digest([record.session.id, record.session.client_id, version, record.session.state,
                        reason, [r.model_dump(mode="json") for r in rows]])
    return {
        "session_id": record.session.id, "client_id": record.session.client_id,
        "alias": plan.client.alias if plan is not None else "미등록 대상자",
        "started_at": record.session.started_at, "session_state": record.session.state,
        "channel": channel, "revision": revision,
        "status": saved.status if saved else DraftStatus.DRAFT, "note": saved.note if saved else "",
        "approved_at": saved.approved_at if saved else None, "can_edit": reason is None,
        "read_only_reason": reason, "rows": rows,
    }


def _get(checkin: CheckinService, session_id: str, channel):
    with checkin.store.lock:
        return _view(checkin, checkin._record(session_id), channel)


def _save(checkin: CheckinService, session_id: str, channel, body: ReviewEdit, approve: bool):
    record = checkin._locked_record(session_id)
    with record.turn_lock, checkin.store.lock:
        current = _view(checkin, record, channel)
        if not current["can_edit"]:
            raise HTTPException(409, current["read_only_reason"])
        if body.revision != current["revision"]:
            raise HTTPException(409, "다른 변경이 반영되었습니다. 최신 면담 기록을 다시 확인해 주세요.")
        editable = {row.id for row in current["rows"] if row.editable}
        if body.summaries.keys() - editable:
            raise HTTPException(422, "이 통화에서 근거 발화가 확인된 항목만 수정할 수 있습니다.")
        previous = record.interview_review
        summaries = {k: v for k, v in previous.summaries.items() if k in editable} if previous else {}
        summaries.update(body.summaries)
        frozen = None
        if approve:
            frozen = [row.model_copy(update={"summary": summaries.get(row.id, row.summary), "editable": False})
                      for row in current["rows"]]
        with checkin.store.transaction(session_id):
            record.interview_review = InterviewReview(
                version=(previous.version if previous else 0) + 1,
                status=DraftStatus.APPROVED if approve else DraftStatus.DRAFT,
                approved_rows=frozen, approved_at=checkin.clock() if approve else None,
                note=body.note, summaries={} if approve else summaries,
            )
        return _view(checkin, record, channel)


def _context(request: Request, session_id: str):
    calls = request.app.state.call_service
    # Call mutations acquire the call lock before the session lock. Read the call first.
    return calls.checkin, session_id, calls.database.mode_for_session(session_id)


@router.get("/sessions/{session_id}/interview-review")
def get_interview(request: Request, session_id: str):
    return invoke(_get, *_context(request, session_id))


@router.put("/sessions/{session_id}/interview-review")
def save_interview(request: Request, session_id: str, body: ReviewEdit):
    return invoke(_save, *_context(request, session_id), body, False)


@router.post("/sessions/{session_id}/interview-review/approve")
def approve_interview(request: Request, session_id: str, body: ReviewEdit):
    return invoke(_save, *_context(request, session_id), body, True)
