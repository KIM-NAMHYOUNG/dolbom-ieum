from datetime import date, datetime
from pathlib import Path
from threading import Lock

from sqlalchemy import UniqueConstraint, text
from sqlalchemy.engine import URL
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool
from sqlmodel import Field, Session, SQLModel, create_engine, select, update

from app.domain.models import RecordDraft


class DraftRow(SQLModel, table=True):
    __tablename__ = "record_drafts"
    __table_args__ = (UniqueConstraint("client_id", "period_start", "period_end"),)

    id: str = Field(primary_key=True)
    client_id: str
    period_start: date
    period_end: date
    created_at: datetime
    revision: int
    payload: str


class DraftVersionRow(SQLModel, table=True):
    __tablename__ = "record_draft_versions"
    __table_args__ = (UniqueConstraint("client_id", "period_start", "period_end", "generation"),)

    id: str = Field(primary_key=True)
    client_id: str
    period_start: date
    period_end: date
    generation: int
    created_at: datetime
    revision: int
    payload: str


def period_query(client_id: str, start: date, end: date):
    return select(DraftRow).where(
        DraftRow.client_id == client_id, DraftRow.period_start == start, DraftRow.period_end == end,
    )


class DraftStore:
    def __init__(self, path: Path | None):
        self.lock = Lock()
        connect_args = {"check_same_thread": False}
        if path is None:
            self.engine = create_engine("sqlite://", connect_args=connect_args, poolclass=StaticPool)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            self.engine = create_engine(
                URL.create("sqlite+pysqlite", database=str(path)), connect_args=connect_args,
            )
        SQLModel.metadata.create_all(self.engine, tables=[DraftRow.__table__, DraftVersionRow.__table__])

    @staticmethod
    def get_row(db: Session, draft_id: str) -> DraftRow | DraftVersionRow | None:
        return db.get(DraftVersionRow, draft_id) or db.get(DraftRow, draft_id)

    @staticmethod
    def latest_row(db: Session, client_id: str, start: date, end: date):
        version = db.exec(select(DraftVersionRow).where(
            DraftVersionRow.client_id == client_id,
            DraftVersionRow.period_start == start, DraftVersionRow.period_end == end,
        ).order_by(DraftVersionRow.generation.desc())).first()
        return version or db.exec(period_query(client_id, start, end)).one_or_none()

    def close(self) -> None:
        self.engine.dispose()

    def for_client(self, client_id: str) -> list[RecordDraft]:
        with self.lock, Session(self.engine) as db:
            rows = list(db.exec(select(DraftRow).where(DraftRow.client_id == client_id)))
            rows.extend(db.exec(select(DraftVersionRow).where(DraftVersionRow.client_id == client_id)))
            records = [RecordDraft.model_validate_json(row.payload) for row in rows]
            return sorted(records, key=lambda record: (record.created_at.isoformat(), record.generation, record.id), reverse=True)

    def get(self, draft_id: str) -> RecordDraft | None:
        with self.lock, Session(self.engine) as db:
            row = self.get_row(db, draft_id)
            return RecordDraft.model_validate_json(row.payload) if row else None

    def for_period(self, client_id: str, start: date, end: date) -> RecordDraft | None:
        with self.lock, Session(self.engine) as db:
            row = self.latest_row(db, client_id, start, end)
            return RecordDraft.model_validate_json(row.payload) if row else None

    def create(self, draft: RecordDraft) -> RecordDraft:
        with self.lock, Session(self.engine) as db:
            db.add(DraftRow(
                id=draft.id, client_id=draft.client_id, period_start=draft.period_start,
                period_end=draft.period_end, created_at=draft.created_at, revision=draft.revision,
                payload=draft.model_dump_json(),
            ))
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                row = self.latest_row(db, draft.client_id, draft.period_start, draft.period_end)
                if row is None:
                    raise
                return RecordDraft.model_validate_json(row.payload)
            return draft

    def replace(self, draft: RecordDraft, expected_revision: int) -> bool:
        with self.lock, Session(self.engine) as db:
            row_type = DraftVersionRow if db.get(DraftVersionRow, draft.id) is not None else DraftRow
            # The revision check also protects concurrent requests handled by different server processes.
            updated = db.exec(update(row_type).where(
                row_type.id == draft.id, row_type.revision == expected_revision,
            ).values(revision=draft.revision, payload=draft.model_dump_json()))
            db.commit()
            return updated.rowcount == 1

    def fork(self, source: RecordDraft, candidate: RecordDraft) -> RecordDraft | None:
        """Append a generation atomically; approved rows are never replaced."""
        with self.lock, Session(self.engine) as db:
            db.exec(text("BEGIN IMMEDIATE"))
            original = self.get_row(db, source.id)
            if original is None or original.revision != source.revision:
                return None
            latest = self.latest_row(db, source.client_id, source.period_start, source.period_end)
            if latest is None:
                return None
            current = RecordDraft.model_validate_json(latest.payload)
            if current.source_fingerprint == candidate.source_fingerprint:
                return current
            if current.id != source.id:
                return None
            fresh = candidate.model_copy(update={
                "generation": current.generation + 1, "source_record_id": current.id,
            })
            db.add(DraftVersionRow(
                id=fresh.id, client_id=fresh.client_id, period_start=fresh.period_start,
                period_end=fresh.period_end, generation=fresh.generation,
                created_at=fresh.created_at, revision=fresh.revision, payload=fresh.model_dump_json(),
            ))
            db.commit()
            return fresh
