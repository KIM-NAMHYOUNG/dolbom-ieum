"""Web and simulated call logs share the conversation database atomically."""

from contextlib import contextmanager
from datetime import datetime
from threading import RLock, local
from typing import Any, Literal

from sqlalchemy import func
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool
from sqlmodel import Field, Session as DatabaseSession, SQLModel, create_engine, select, update
from pydantic import AwareDatetime, Field as ModelField, model_validator

from app.domain.models import CallAlert, Strict
from app.session_store import ConversationAlertRow, ConversationRow, SavedSession


class CallEvent(Strict):
    id: str
    type: str
    at: datetime
    note: str


class CallRecord(Strict):
    id: str
    client_id: str
    mode: Literal['demo', 'web'] = 'demo'
    provider: Literal['simulated', 'browser'] = 'simulated'
    direction: Literal['outbound'] = 'outbound'
    status: Literal['queued', 'ringing', 'in_progress', 'completed', 'stopped', 'no_answer', 'escalated', 'cancelled'] = 'queued'
    revision: int = ModelField(default=1, ge=1)
    session_id: str | None = None
    last_turn_index: int | None = None
    created_at: datetime
    scheduled_for: AwareDatetime | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None
    duration_seconds: int | None = None
    recording_status: Literal['not_recorded'] = 'not_recorded'
    recording_note: str = '모의 텍스트 통화로 녹음 파일이 없습니다.'
    events: list[CallEvent] = ModelField(default_factory=list)
    alert: CallAlert | None = None

    @model_validator(mode='after')
    def matching_provider(self):
        if self.provider != ('browser' if self.mode == 'web' else 'simulated'):
            raise ValueError('Call mode and provider do not match')
        return self


class CallDetail(Strict):
    call: CallRecord
    session: dict[str, Any] | None = None


class CallRow(SQLModel, table=True):
    __tablename__ = 'phone_calls'
    id: str = Field(primary_key=True)
    creation_key: str = Field(index=True, unique=True)
    client_id: str = Field(index=True)
    session_id: str | None = Field(default=None, unique=True)
    revision: int
    payload: str


class CallConflict(Exception):
    pass


class CallPersistence:
    """Stage only this thread's phone turn; unrelated browser turns use the original DB."""

    def __init__(self, original, engine: Engine):
        self.original, self.engine = original, engine
        self._local = local()

    @contextmanager
    def stage(self, *, new_locks=None):
        if getattr(self._local, 'pending', None) is not None:
            raise RuntimeError('Nested phone transaction')
        pending = {}
        self._local.pending = pending
        self._local.new_locks = new_locks
        try:
            yield pending
        finally:
            self._local.pending = None
            self._local.new_locks = None

    def save(self, records, alerts):
        pending = getattr(self._local, 'pending', None)
        if pending is None:
            if self.original is not None:
                self.original.save(records, alerts)
            return
        for record in records:
            if self._local.new_locks is not None and record.session.id not in pending:
                lock = RLock()
                lock.acquire()  # The new record is still protected by Store.lock here.
                record.turn_lock = lock
                self._local.new_locks.append(lock)
            snapshot = SavedSession.capture(record)
            pending[record.session.id] = (snapshot, [alert.model_copy(deep=True) for alert in alerts
                                                   if alert.session_id == record.session.id])


class CallStore:
    def __init__(self, engine: Engine | None):
        self.lock = RLock()
        self.owns_engine = engine is None
        self.engine = engine if engine is not None else create_engine(
            'sqlite://', connect_args={'check_same_thread':False}, poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(self.engine, tables=[CallRow.__table__, ConversationRow.__table__,
                                                        ConversationAlertRow.__table__])

    def close(self):
        if self.owns_engine:
            self.engine.dispose()

    @staticmethod
    def _view(row: CallRow) -> CallRecord:
        record = CallRecord.model_validate_json(row.payload)
        if (record.id, record.client_id, record.session_id, record.revision) != (
            row.id, row.client_id, row.session_id, row.revision,
        ):
            raise ValueError('Invalid saved call record')
        return record

    def all(self) -> list[CallRecord]:
        with self.lock, DatabaseSession(self.engine) as db:
            return [self._view(row) for row in db.exec(select(CallRow))]

    def get(self, call_id: str) -> CallRecord | None:
        with self.lock, DatabaseSession(self.engine) as db:
            row = db.get(CallRow, call_id)
            return self._view(row) if row else None

    def mode_for_session(self, session_id: str) -> Literal['web', 'demo'] | None:
        with self.lock, DatabaseSession(self.engine) as db:
            row = db.exec(select(CallRow).where(CallRow.session_id == session_id)).first()
            return self._view(row).mode if row else None

    def create(self, record: CallRecord, creation_key: str) -> CallRecord:
        with self.lock, DatabaseSession(self.engine) as db:
            existing = db.exec(select(CallRow).where(CallRow.creation_key == creation_key)).first()
            if existing:
                saved = self._view(existing)
                if (saved.client_id, saved.mode, saved.scheduled_for) != (
                    record.client_id, record.mode, record.scheduled_for,
                ):
                    raise CallConflict('이미 사용한 통화 요청 번호예요.')
                return saved
            db.add(CallRow(id=record.id,client_id=record.client_id,session_id=None,revision=record.revision,
                           creation_key=creation_key,payload=record.model_dump_json()))
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise CallConflict('통화 요청이 이미 처리됐어요. 목록을 다시 확인해 주세요.') from None
            return record

    @staticmethod
    def _sessions(db, pending):
        # Same rows and checkpoint contract as SessionDatabase.save, in the call transaction.
        next_session = (db.exec(select(func.max(ConversationRow.position))).one() or 0) + 1
        next_alert = (db.exec(select(func.max(ConversationAlertRow.position))).one() or 0) + 1
        for snapshot, alerts in pending.values():
            active = {alert.id for alert in alerts}
            for old in db.exec(select(ConversationAlertRow).where(
                ConversationAlertRow.session_id == snapshot.session.id,
            )):
                if old.id not in active:
                    old.active = False
                    db.add(old)
            row = db.get(ConversationRow,snapshot.session.id)
            if row is None:
                row = ConversationRow(id=snapshot.session.id,position=next_session,payload='')
                next_session += 1
            row.payload = snapshot.model_dump_json()
            db.add(row)
            for alert in alerts:
                old = db.get(ConversationAlertRow,alert.id)
                if old is None:
                    old = ConversationAlertRow(id=alert.id,session_id=alert.session_id,position=next_alert,payload='')
                    next_alert += 1
                old.payload, old.active = alert.model_dump_json(), True
                db.add(old)

    def commit(self, updated: CallRecord, expected_revision: int, pending=None):
        with self.lock, DatabaseSession(self.engine) as db:
            result = db.exec(update(CallRow).where(
                CallRow.id == updated.id, CallRow.revision == expected_revision,
            ).values(session_id=updated.session_id,revision=updated.revision,payload=updated.model_dump_json()))
            if result.rowcount != 1:
                raise CallConflict('통화 기록이 바뀌었어요. 최신 내용을 다시 열어 주세요.')
            self._sessions(db,pending or {})
            db.commit()
