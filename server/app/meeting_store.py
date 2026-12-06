from datetime import datetime

from sqlalchemy import UniqueConstraint, update
from sqlmodel import Field, Session, SQLModel, select

from app.domain.models import MeetingDraft
from app.draft_store import DraftStore


class MeetingRow(SQLModel, table=True):
    __tablename__ = "meeting_drafts"
    __table_args__ = (UniqueConstraint("record_id", "source_revision"),)

    id: str = Field(primary_key=True)
    record_id: str
    source_revision: int
    created_at: datetime
    revision: int
    payload: str


class MeetingSourceChanged(Exception):
    pass


class MeetingStore:
    """Borrow the record database, so source checks and writes share one transaction."""

    def __init__(self, drafts: DraftStore):
        self.drafts = drafts
        self.engine = drafts.engine
        self.lock = drafts.lock
        SQLModel.metadata.create_all(self.engine, tables=[MeetingRow.__table__])

    def for_record(self, record_id: str) -> list[MeetingDraft]:
        with self.lock, Session(self.engine) as db:
            rows = db.exec(select(MeetingRow).where(MeetingRow.record_id == record_id).order_by(
                MeetingRow.source_revision.desc(), MeetingRow.created_at.desc(),
            ))
            return [MeetingDraft.model_validate_json(row.payload) for row in rows]

    def get(self, meeting_id: str) -> MeetingDraft | None:
        with self.lock, Session(self.engine) as db:
            row = db.get(MeetingRow, meeting_id)
            return MeetingDraft.model_validate_json(row.payload) if row else None

    def _check_source(self, db: Session, meeting: MeetingDraft) -> None:
        source = self.drafts.get_row(db, meeting.record_id)
        if source is None or source.revision != meeting.source_revision:
            raise MeetingSourceChanged()
        latest = self.drafts.latest_row(db, source.client_id, source.period_start, source.period_end)
        if latest is None or latest.id != source.id:
            raise MeetingSourceChanged()

    def create(self, meeting: MeetingDraft) -> MeetingDraft:
        with self.lock, Session(self.engine) as db:
            # SQLite's write reservation prevents another process changing the source
            # between checking its revision and committing this dependent document.
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            self._check_source(db, meeting)
            existing = db.exec(select(MeetingRow).where(
                MeetingRow.record_id == meeting.record_id,
                MeetingRow.source_revision == meeting.source_revision,
            )).one_or_none()
            if existing is not None:
                return MeetingDraft.model_validate_json(existing.payload)
            db.add(MeetingRow(
                id=meeting.id, record_id=meeting.record_id, source_revision=meeting.source_revision,
                created_at=meeting.created_at, revision=meeting.revision, payload=meeting.model_dump_json(),
            ))
            db.commit()
            return meeting

    def replace(self, meeting: MeetingDraft, expected_revision: int) -> bool:
        with self.lock, Session(self.engine) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            self._check_source(db, meeting)
            updated = db.exec(update(MeetingRow).where(
                MeetingRow.id == meeting.id, MeetingRow.revision == expected_revision,
            ).values(revision=meeting.revision, payload=meeting.model_dump_json()))
            db.commit()
            return updated.rowcount == 1
