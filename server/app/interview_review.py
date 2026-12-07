"""Per-conversation staff wording. Source turns and screened facts are never edited here."""

import hashlib
import json
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, StringConstraints

from app.api import invoke
from app.dialogue.phrasing import elder_questions
from app.dialogue.service import CheckinService
from app.domain.drafting import format_fact_value
from app.domain.models import (
    Certainty, DraftStatus, InterviewReview, InterviewRow, ObservationPeriod, SessionState, Speaker, Strict,
)
from app.domain.registry import Registry
from app.facts.interview_answers import answer_summary, question_responses
from app.store import SessionRecord

router = APIRouter(prefix="/api", tags=["interview review"])
Summary = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
ENDED_STATES = (SessionState.COMPLETED, SessionState.STOPPED, SessionState.ESCALATED, SessionState.NO_ANSWER)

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
    responses = {question.index: (entry, question, answer, summary)
                 for entry, question, answer, summary in question_responses(record, registry)}
    catalog = {(domain.id, item.key): item for domain in registry.values() for item in domain.items}
    rows = {}
    linked = set()
    asked_keys = {(entry.domain, entry.item) for entry, _, _, _ in responses.values()}
    edits = record.interview_review.summaries if record.interview_review else {}

    def add(key, row_id, summary, question=None, answer=None):
        editable = summary is not None
        if answer is not None and row_id in edits:
            summary = edits[row_id]
            editable = True
        recorded = bool(summary and summary != "미기록")
        item = catalog[key]
        rows[row_id] = (key, InterviewRow(
            id=row_id, label=_REVIEW_LABELS.get(item.key, item.label), summary=summary if recorded else "미기록",
            record_status="recorded" if recorded else "unrecorded", question=question, answer=answer, editable=editable,
        ))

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
        response = responses.get(question.index) if question else None
        direct = response is not None and (response[0].domain, response[0].item) == key
        raw = answer_summary(answer, response[0].question if direct else "")
        summary = None
        if raw and fact.value is not None and fact.certainty != Certainty.UNCONFIRMED:
            if type(fact.value) is bool and item.key in _BOOL_SUMMARIES:
                positive, negative = _BOOL_SUMMARIES[item.key]
                summary = positive if fact.value else negative
            else:
                summary = format_fact_value(item, fact)
            if fact.certainty == Certainty.INFERRED:
                summary += " (추정)"
            if fact.period == ObservationPeriod.EARLIER:
                summary = "과거 상태 · " + summary
        elif direct and response[2] is not None:
            # Uncoded remarks can still describe part of the answer to this particular question.
            summary = raw
        if question is not None:
            linked.add((key, question.index))
        # A corrected or re-extracted fact must never inherit an edit to a different observation.
        row_id = "f-" + _digest(fact.model_dump(mode="json"))
        add(key, row_id, summary, question, answer)

    for index, (entry, question, answer, summary) in responses.items():
        key = (entry.domain, entry.item)
        if key not in catalog or (key, index) in linked:
            continue
        # Without a structured fact, only repeat the person's own words; do not interpret them.
        row_id = f"q-{index}-{entry.domain.value}-{entry.item}"
        add(key, row_id, summary, question, answer)

    seen = {key for key, _ in rows.values()}
    for entry in record.agenda:
        if entry.domain is None:
            continue
        domain = registry[entry.domain]
        # Some saved agendas contain only the question, from before item IDs were persisted.
        key = (entry.domain, entry.item or domain.question_items.get(entry.question))
        if key in catalog and key not in seen:
            add(key, f"p-{key[0].value}-{key[1]}", None)
            seen.add(key)

    # Reprompts and clarifications are one checklist item. Show a missing row only
    # when no attempt yielded information, preferring its latest actual reply as evidence.
    # A reviewer can also explicitly clear a supported summary and later restore it.
    # Retain such edited rows across subsequent saves just like other staff wording.
    supported = {key for key, row in rows.values() if row.editable}
    missing = {}
    for key, row in rows.values():
        if key not in supported and (key not in missing or row.answer is not None):
            missing[key] = row
    result = [row for _, row in rows.values() if row.editable] + list(missing.values())
    return sorted(result, key=lambda r: (r.answer or r.question).index
                  if (r.answer or r.question) else float("inf"))


def _read_only_reason(record: SessionRecord, rows: list[InterviewRow]) -> str | None:
    if record.interview_review and record.interview_review.status == DraftStatus.APPROVED:
        return "승인된 면담 기록입니다."
    answered = any(row.answer is not None for row in rows)
    if record.session.state == SessionState.NO_ANSWER and not answered:
        return "응답이 없어 검토할 면담 내용이 없습니다."
    if record.session.state not in ENDED_STATES:
        return "통화가 끝난 뒤 면담 기록을 검토할 수 있습니다."
    if record.extraction == "pending" or record.extracting:
        return "통화 내용을 정리하고 있습니다. 잠시 후 다시 확인해 주세요."
    if not answered:
        return "이 통화에는 면담 항목에 연결된 답변이 없습니다."
    return None


def list_review_status(record: SessionRecord, registry: Registry) -> Literal["pending", "draft", "approved"] | None:
    if record.interview_review:
        return record.interview_review.status.value
    if record.session.state not in ENDED_STATES:
        return None
    return "pending" if _read_only_reason(record, _source_rows(record, registry)) is None else None


def _approved_row(row: InterviewRow) -> InterviewRow:
    if row.record_status is not None:
        return row
    # Interpret the frozen wording/evidence only; later re-extraction cannot change an approval.
    recorded = row.answer is not None and row.summary not in {"", "미기록", "확인 필요", "답변 미확인"}
    if recorded and row.summary == row.answer.text:
        recorded = answer_summary(row.answer, row.question.text if row.question else "") is not None
    return row.model_copy(update={"record_status": "recorded" if recorded else "unrecorded",
                                  "summary": row.summary if recorded else "미기록"})


def _view(checkin: CheckinService, record: SessionRecord, channel):
    saved = record.interview_review
    if saved and saved.approved_rows is not None:
        rows = [_approved_row(row) for row in saved.approved_rows]
    else:
        rows = _source_rows(record, checkin.registry)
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
        "read_only_reason": reason, "rows": rows, "elder_questions": elder_questions(record.session),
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
            frozen = []
            for row in current["rows"]:
                summary = summaries.get(row.id, row.summary)
                frozen.append(row.model_copy(update={"summary": summary, "editable": False,
                    "record_status": "unrecorded" if summary == "미기록" else "recorded"}))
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
    channel = calls.database.mode_for_session(session_id)
    if invoke(calls.checkin._locked_record, session_id).session.interviewer:
        channel = "visit"
    return calls.checkin, session_id, channel


@router.get("/sessions/{session_id}/interview-review")
def get_interview(request: Request, session_id: str):
    return invoke(_get, *_context(request, session_id))


@router.put("/sessions/{session_id}/interview-review")
def save_interview(request: Request, session_id: str, body: ReviewEdit):
    return invoke(_save, *_context(request, session_id), body, False)


@router.post("/sessions/{session_id}/interview-review/approve")
def approve_interview(request: Request, session_id: str, body: ReviewEdit):
    return invoke(_save, *_context(request, session_id), body, True)
