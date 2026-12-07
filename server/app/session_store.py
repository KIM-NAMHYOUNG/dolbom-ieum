"""SQLite checkpoints for conversations, kept separate from approved record drafts."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal, TYPE_CHECKING

from pydantic import Field as ModelField
from sqlalchemy import func
from sqlalchemy.engine import URL
from sqlmodel import Field, Session as DatabaseSession, SQLModel, create_engine, select

from app.dialogue.machine import (
    AgendaItem, Checking, Closing, Confirming, DialogueState, Ended, Greeting,
)
from app.domain.models import Alert, DomainId, Fact, FactReviewAudit, InterviewReview, ObservationPeriod, Session, SessionState, Strict

if TYPE_CHECKING:
    from app.store import SessionRecord


class SavedGreeting(Strict):
    kind: Literal["greeting"] = "greeting"


class SavedChecking(Strict):
    kind: Literal["checking"] = "checking"
    cursor: int = ModelField(ge=0)


class SavedClosing(Strict):
    kind: Literal["closing"] = "closing"


class SavedEnded(Strict):
    kind: Literal["ended"] = "ended"
    outcome: SessionState


SavedResume = Annotated[
    SavedGreeting | SavedChecking | SavedClosing | SavedEnded, ModelField(discriminator="kind"),
]


class SavedConfirming(Strict):
    kind: Literal["confirming"] = "confirming"
    category: str
    resume: SavedResume
    trigger_quote: str | None = None


SavedPhase = Annotated[
    SavedGreeting | SavedChecking | SavedClosing | SavedEnded | SavedConfirming,
    ModelField(discriminator="kind"),
]


def _save_phase(phase):
    match phase:
        case Greeting():
            return SavedGreeting()
        case Checking(cursor):
            return SavedChecking(cursor=cursor)
        case Closing():
            return SavedClosing()
        case Ended(outcome):
            return SavedEnded(outcome=outcome)
        case Confirming(category, resume, quote):
            return SavedConfirming(category=category, resume=_save_phase(resume), trigger_quote=quote)
    raise ValueError("Unsupported dialogue phase")


def _restore_phase(phase):
    match phase:
        case SavedGreeting():
            return Greeting()
        case SavedChecking(cursor=cursor):
            return Checking(cursor)
        case SavedClosing():
            return Closing()
        case SavedEnded(outcome=outcome):
            return Ended(outcome)
        case SavedConfirming(category=category, resume=resume, trigger_quote=quote):
            return Confirming(category, _restore_phase(resume), quote)
    raise ValueError("Unsupported saved dialogue phase")


class SavedAgendaItem(Strict):
    domain: DomainId | None
    question: str
    item: str | None = None
    reason: str = "primary"
    period: ObservationPeriod | None = None
    question_id: str | None = None
    questionnaire_version: str | None = None
    source_ids: list[str] = []
    welfare_id: str | None = None

    @classmethod
    def capture(cls, item: AgendaItem) -> SavedAgendaItem:
        return cls(domain=item.domain, question=item.question, item=item.item,
                   reason=item.reason, period=item.period, question_id=item.question_id,
                   questionnaire_version=item.questionnaire_version, source_ids=list(item.source_ids),
                   welfare_id=item.welfare_id)

    def restore(self) -> AgendaItem:
        return AgendaItem(self.domain, self.question, self.item, self.reason, self.period,
                          self.question_id, self.questionnaire_version, tuple(self.source_ids), self.welfare_id)


class SavedSession(Strict):
    session: Session
    phase: SavedPhase
    silences: int = ModelField(ge=0)
    agenda: list[SavedAgendaItem]
    alert_ids: list[str]
    facts: list[Fact]
    rejected_facts: int = ModelField(ge=0)
    extraction: Literal["not_started", "pending", "done", "failed", "skipped"]
    extraction_note: str | None
    phrasing_sources: dict[int, str]
    extracting: bool
    changes_checked: bool
    asked_items: dict[int, SavedAgendaItem] = {}
    clarified: list[int] = []
    fact_reviews: list[FactReviewAudit] = []
    interview_review: InterviewReview | None = None
    welfare_handled_at: datetime | None = None

    @classmethod
    def capture(cls, record: SessionRecord) -> SavedSession:
        return cls(
            session=record.session, phase=_save_phase(record.dialogue.phase),
            silences=record.dialogue.silences,
            agenda=[SavedAgendaItem.capture(item) for item in record.agenda],
            alert_ids=list(record.alert_ids), facts=list(record.facts), rejected_facts=record.rejected_facts,
            extraction=record.extraction, extraction_note=record.extraction_note,
            phrasing_sources=dict(record.phrasing_sources), extracting=record.extracting,
            changes_checked=record.changes_checked,
            asked_items={index: SavedAgendaItem.capture(item) for index, item in record.asked_items.items()},
            clarified=list(record.dialogue.clarified),
            fact_reviews=list(record.fact_reviews),
            interview_review=record.interview_review, welfare_handled_at=record.welfare_handled_at,
        )

    def restore(self, *, recover_interrupted: bool = True) -> SessionRecord:
        from app.store import SessionRecord

        # A process-local worker cannot survive a restart. Keep its durable request queued.
        interrupted = recover_interrupted and (self.extracting or self.extraction == "pending")
        return SessionRecord(
            session=self.session,
            dialogue=DialogueState(_restore_phase(self.phase), self.silences, tuple(self.clarified)),
            agenda=tuple(item.restore() for item in self.agenda),
            alert_ids=list(self.alert_ids), facts=list(self.facts), rejected_facts=self.rejected_facts,
            extraction="pending" if interrupted else self.extraction,
            extraction_note="정리가 중단되었어요. 다시 정리해 주세요." if interrupted else self.extraction_note,
            phrasing_sources=dict(self.phrasing_sources),
            extracting=False if recover_interrupted else self.extracting, changes_checked=self.changes_checked,
            asked_items={index: item.restore() for index, item in self.asked_items.items()},
            fact_reviews=list(self.fact_reviews),
            interview_review=self.interview_review, welfare_handled_at=self.welfare_handled_at,
        )


class ConversationRow(SQLModel, table=True):
    __tablename__ = "checkin_sessions"

    id: str = Field(primary_key=True)
    position: int
    payload: str


class ConversationAlertRow(SQLModel, table=True):
    __tablename__ = "checkin_alerts"

    id: str = Field(primary_key=True)
    session_id: str = Field(index=True)
    position: int
    payload: str
    active: bool = True


class SessionDatabase:
    """Single application store; callers serialize mutations with Store.lock."""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.engine = create_engine(
            URL.create("sqlite+pysqlite", database=str(path)),
            connect_args={"check_same_thread": False, "timeout": 15},
        )
        SQLModel.metadata.create_all(
            self.engine, tables=[ConversationRow.__table__, ConversationAlertRow.__table__],
        )

    def close(self) -> None:
        self.engine.dispose()

    def load(self) -> tuple[list[SessionRecord], list[Alert]]:
        with DatabaseSession(self.engine) as db:
            sessions = [SavedSession.model_validate_json(row.payload).restore() for row in db.exec(
                select(ConversationRow).order_by(ConversationRow.position, ConversationRow.id),
            )]
            alerts = [Alert.model_validate_json(row.payload) for row in db.exec(
                select(ConversationAlertRow).where(ConversationAlertRow.active == True).order_by(
                    ConversationAlertRow.position, ConversationAlertRow.id,
                ),
            )]
        alert_ids = {alert.id for alert in alerts}
        session_ids = {record.session.id for record in sessions}
        if any(set(record.alert_ids) - alert_ids for record in sessions):
            raise ValueError("Saved conversation refers to a missing alert")
        if any(alert.session_id not in session_ids for alert in alerts):
            raise ValueError("Saved alert refers to a missing conversation")
        return sessions, alerts

    def save(self, records: list[SessionRecord], alerts: list[Alert]) -> None:
        # Conversations and their generated/updated alerts commit together.
        snapshots = [SavedSession.capture(record) for record in records]
        with DatabaseSession(self.engine) as db:
            next_session = (db.exec(select(func.max(ConversationRow.position))).one() or 0) + 1
            next_alert = (db.exec(select(func.max(ConversationAlertRow.position))).one() or 0) + 1
            session_ids = [snapshot.session.id for snapshot in snapshots]
            active_alert_ids = {alert.id for alert in alerts}
            if session_ids:
                for row in db.exec(select(ConversationAlertRow).where(
                    ConversationAlertRow.session_id.in_(session_ids),
                )):
                    if row.id not in active_alert_ids:
                        row.active = False
                        db.add(row)
            for snapshot in snapshots:
                row = db.get(ConversationRow, snapshot.session.id)
                if row is None:
                    row = ConversationRow(id=snapshot.session.id, position=next_session, payload="")
                    next_session += 1
                row.payload = snapshot.model_dump_json()
                db.add(row)
            for alert in alerts:
                row = db.get(ConversationAlertRow, alert.id)
                if row is None:
                    row = ConversationAlertRow(
                        id=alert.id, session_id=alert.session_id, position=next_alert, payload="",
                    )
                    next_alert += 1
                row.payload = alert.model_dump_json()
                row.active = True
                db.add(row)
            db.commit()
