"""Interviews asked by a person. The checklist, emergency rules and review match the AI call."""

from dataclasses import replace
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import StringConstraints

from app.api import invoke, schedule, service
from app.dialogue.machine import AgendaItem, DialogueState, Ended
from app.dialogue.service import CheckinService, UnknownSession
from app.domain.drafting import observation_date
from app.domain.models import (Alert, AlertSource, AlertStatus, Session, SessionState, Severity, Speaker, Strict,
                               Turn)
from app.safety.emergency import EmergencyHit, Level
from app.store import SessionRecord

router = APIRouter(prefix="/api/visits", tags=["visits"])


class StartVisit(Strict):
    client_id: str
    interviewer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class AnswerEdit(Strict):
    text: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class EmergencyReport(Strict):
    category: str
    index: int | None = None


def _answers(record: SessionRecord) -> dict[int, Turn]:
    turns = record.session.turns
    positions = {item.question: index for index, item in enumerate(record.agenda)}
    return {positions[question.text]: answer for question, answer in zip(turns[::2], turns[1::2])}


def _write(checkin: CheckinService, record: SessionRecord, answers: dict[int, Turn]) -> None:
    """Rebuild the transcript from the answers, in checklist order."""
    turns, asked = [], {}
    for position, answer in sorted(answers.items()):
        item = record.agenda[position]
        if item.domain is not None:
            asked[len(turns)] = _sourced(checkin, item)
        turns += [Turn(index=len(turns), speaker=Speaker.AI, text=item.question, at=answer.at),
                  answer.model_copy(update={"index": len(turns) + 1})]
    record.session = record.session.model_copy(update={"turns": turns})
    record.asked_items = asked


def _sourced(checkin: CheckinService, item: AgendaItem) -> AgendaItem:
    reference = checkin.question_bank.by_text(item.question) if checkin.question_bank else None
    if reference is None:
        return item
    return replace(item, question_id=reference.id, questionnaire_version=checkin.question_bank.version,
                   source_ids=tuple(ref.source_id for ref in reference.refs))


def _notice(checkin: CheckinService, category_id: str, certain: bool):
    category = checkin.lexicon.category(category_id)
    return {"certain": certain, "category": category.id, "label": category.label, "hotline": category.hotline,
            "confirm": category.confirm}


def _waiting(checkin: CheckinService, record: SessionRecord):
    """One notice for each kind of emergency staff have not resolved, for an interviewer who reopens the visit."""
    if record.session.state != SessionState.IN_PROGRESS:
        return []
    positions = {answer.text: index for index, answer in _answers(record).items()}
    notices = {}
    for alert in map(checkin.store.alerts.__getitem__, record.alert_ids):
        if alert.source != AlertSource.EMERGENCY_RULE or alert.status == AlertStatus.RESOLVED:
            continue
        category = alert.rule_id.removeprefix("emergency.").removesuffix(".visit")
        certain = alert.severity == Severity.URGENT
        if certain or category not in notices:
            index = next((positions[quote] for quote in alert.evidence_quotes if quote in positions), None)
            notices[category] = _notice(checkin, category, certain) | {"index": index}
    return list(notices.values())


def _view(checkin: CheckinService, record: SessionRecord, hit: EmergencyHit | None = None):
    answers = _answers(record)
    return {
        "session": checkin._view(record),
        "items": [{
            "index": index, "label": checkin.registry[item.domain].label if item.domain else "복지 안내",
            "question": item.question, "answer": answers[index].text if index in answers else "",
        } for index, item in enumerate(record.agenda)],
        "emergency": _notice(checkin, hit.category, hit.level == Level.CERTAIN) if hit else None,
        "waiting": _waiting(checkin, record),
    }


def _visit(checkin: CheckinService, session_id: str) -> SessionRecord:
    record = checkin._locked_record(session_id)
    if record.session.interviewer is None:
        raise UnknownSession(session_id)
    return record


def _require_open(record: SessionRecord) -> None:
    if record.session.state != SessionState.IN_PROGRESS:
        raise HTTPException(409, "이미 마친 면담입니다.")


def _alert(checkin: CheckinService, record: SessionRecord, severity: Severity, rule_id: str, quote: str | None,
           replaced: str | None = None) -> None:
    """Add an alert, or bring an open one up to date while the same answer is still being typed."""
    for alert_id in record.alert_ids:
        alert = checkin.store.alerts[alert_id]
        if alert.rule_id != rule_id or alert.status == AlertStatus.RESOLVED:
            continue
        if quote is None:
            # A second press of the button is news once staff have seen the first.
            if not alert.evidence_quotes and alert.status == AlertStatus.NEW:
                return
        elif any(old == replaced or old in quote for old in alert.evidence_quotes):
            checkin.store.alerts[alert_id] = alert.model_copy(update={"evidence_quotes": [quote]})
            return
    checkin._add_alert(record, Alert(
        id=checkin.new_id(), client_id=record.session.client_id, session_id=record.session.id, severity=severity,
        source=AlertSource.EMERGENCY_RULE, rule_id=rule_id, evidence_quotes=[quote] if quote else [],
    ))


def _unfinished(checkin: CheckinService, client_id: str, *, today: bool) -> list[SessionRecord]:
    """Open visits started today, or before today. The caller must hold Store.lock."""
    day = observation_date(checkin.clock())
    return [record for record in checkin.store.sessions.values()
            if record.session.client_id == client_id and record.session.interviewer
            and record.session.state == SessionState.IN_PROGRESS
            and (observation_date(record.session.started_at) == day) == today]


def _close_old(checkin: CheckinService, client_id: str):
    with checkin.store.lock:
        old = _unfinished(checkin, client_id, today=False)
    return [_finish(checkin, record.session.id, left_open=True) for record in old]


def _start(checkin: CheckinService, body: StartVisit):
    agenda = checkin.plan_agenda(body.client_id)
    with checkin.store.lock:
        if unfinished := _unfinished(checkin, body.client_id, today=True):
            return _view(checkin, unfinished[0])
        session = Session(id=checkin.new_id(), client_id=body.client_id, state=SessionState.IN_PROGRESS,
                          started_at=checkin.clock(), interviewer=body.interviewer)
        # The AI dialogue counts as over from the start, so its reply endpoints refuse this session.
        record = SessionRecord(session, DialogueState(Ended(SessionState.IN_PROGRESS)), agenda)
        with checkin.store.transaction(session.id):
            checkin.store.sessions[session.id] = record
        return _view(checkin, record)


def _read(checkin: CheckinService, session_id: str):
    record = _visit(checkin, session_id)
    # A page that reloads during a save needs that answer and its emergency.
    with record.turn_lock, checkin.store.lock:
        return _view(checkin, record)


def _answer(checkin: CheckinService, session_id: str, index: int, text: str):
    record = _visit(checkin, session_id)
    with record.turn_lock:
        _require_open(record)
        if index >= len(record.agenda):
            raise UnknownSession(session_id)
        answers = _answers(record)
        before = answers.get(index)
        # Checked even when unchanged, because the reply to the first save may never have arrived.
        hit = checkin.lexicon.match(text) or (checkin.ai_screen(text) if text and checkin.ai_screen else None)
        with checkin.store.lock:
            with checkin.store.transaction(session_id):
                answers.pop(index, None)
                if text:
                    at = before.at if before and before.text == text else checkin.clock()
                    answers[index] = Turn(index=0, speaker=Speaker.ELDER, text=text, at=at)
                _write(checkin, record, answers)
                if hit:
                    certain = hit.level == Level.CERTAIN
                    _alert(checkin, record, Severity.URGENT if certain else Severity.WATCH,
                           f"emergency.{hit.category}" if certain else f"emergency.{hit.category}.visit", text,
                           replaced=before.text if before else None)
            return _view(checkin, record, hit)


def _report(checkin: CheckinService, session_id: str, body: EmergencyReport):
    if body.category not in checkin.lexicon.categories:
        raise HTTPException(422, "응급 종류를 확인해 주세요.")
    record = _visit(checkin, session_id)
    with record.turn_lock, checkin.store.lock:
        _require_open(record)
        answer = _answers(record).get(body.index)
        with checkin.store.transaction(session_id):
            _alert(checkin, record, Severity.URGENT, f"emergency.{body.category}", answer.text if answer else None)
        return _view(checkin, record, EmergencyHit(body.category, Level.CERTAIN, "reported", ""))


def _finish(checkin: CheckinService, session_id: str, left_open: bool = False):
    record = _visit(checkin, session_id)
    with record.turn_lock, checkin.store.lock:
        if record.session.state == SessionState.IN_PROGRESS:
            urgent = any(checkin.store.alerts[alert_id].severity == Severity.URGENT for alert_id in record.alert_ids)
            outcome = (SessionState.ESCALATED if urgent else
                       SessionState.COMPLETED if record.session.turns else SessionState.STOPPED)
            with checkin.store.transaction(session_id):
                record.dialogue = DialogueState(Ended(outcome))
                checkin._apply(record, [], [])
                if left_open:
                    # Its answers belong to the day they were given, not to the day someone noticed.
                    last = max((turn.at for turn in record.session.turns), default=record.session.started_at)
                    record.session = record.session.model_copy(update={"ended_at": last})
        return checkin._view(record)


@router.post("")
def start_visit(body: StartVisit, request: Request, background: BackgroundTasks):
    checkin = service(request)
    for closed in _close_old(checkin, body.client_id):
        schedule(closed, background, checkin)
    return invoke(_start, checkin, body)


@router.get("/{session_id}")
def read_visit(session_id: str, request: Request):
    return invoke(_read, service(request), session_id)


@router.put("/{session_id}/answers/{index}")
def answer_visit(session_id: str, index: int, body: AnswerEdit, request: Request):
    return invoke(_answer, service(request), session_id, index, body.text)


@router.post("/{session_id}/emergency")
def report_emergency(session_id: str, body: EmergencyReport, request: Request):
    return invoke(_report, service(request), session_id, body)


@router.post("/{session_id}/finish")
def finish_visit(session_id: str, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(_finish, checkin, session_id), background, checkin)
