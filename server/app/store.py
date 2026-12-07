from contextlib import contextmanager
from dataclasses import dataclass, field, fields
from datetime import datetime
from pathlib import Path
from threading import Lock
from typing import Literal

from app.dialogue.machine import AgendaItem, DialogueState
from app.domain.models import Alert, Fact, FactReviewAudit, InterviewReview, Session, SupportPlan
from app.domain.registry import load_plan
from app.session_store import SavedSession, SessionDatabase

ExtractionStatus = Literal["not_started", "pending", "done", "failed", "skipped"]


@dataclass
class SessionRecord:
    session: Session
    dialogue: DialogueState
    agenda: tuple[AgendaItem, ...]
    alert_ids: list[str] = field(default_factory=list)
    facts: list[Fact] = field(default_factory=list)
    rejected_facts: int = 0
    extraction: ExtractionStatus = "not_started"
    extraction_note: str | None = None
    phrasing_sources: dict[int, str] = field(default_factory=dict)
    extracting: bool = False
    changes_checked: bool = False
    asked_items: dict[int, AgendaItem] = field(default_factory=dict)
    fact_reviews: list[FactReviewAudit] = field(default_factory=list)
    interview_review: InterviewReview | None = None
    welfare_handled_at: datetime | None = None
    # Serializes one session's turns while the store lock is released for LLM phrasing.
    # Take it before Store.lock, never while holding Store.lock.
    turn_lock: Lock = field(default_factory=Lock, repr=False, compare=False)


class Store:
    def __init__(self, plans: dict[str, SupportPlan], database: SessionDatabase | None = None):
        self.lock = Lock()
        self.plans = plans
        self.sessions: dict[str, SessionRecord] = {}
        self.alerts: dict[str, Alert] = {}
        self.database = database
        if database is not None:
            records, alerts = database.load()
            self.sessions = {record.session.id: record for record in records}
            self.alerts = {alert.id: alert for alert in alerts}

    def persist(self, *session_ids: str) -> None:
        """Checkpoint committed records only. The caller must hold self.lock."""
        if self.database is not None:
            records = [self.sessions[session_id] for session_id in dict.fromkeys(session_ids)]
            alerts = [self.alerts[alert_id] for record in records for alert_id in record.alert_ids]
            self.database.save(records, alerts)

    def checkpoint(self, *session_ids: str):
        """Capture only the selected records while holding self.lock."""
        result = {}
        for session_id in dict.fromkeys(session_ids):
            record = self.sessions.get(session_id)
            result[session_id] = (
                SavedSession.capture(record) if record is not None else None,
                {alert_id: self.alerts[alert_id] for alert_id in record.alert_ids} if record else {},
            )
        return result

    def restore(self, checkpoint) -> None:
        """Roll back memory as well as SQLite, preserving live turn-lock identities."""
        for session_id, (snapshot, alerts) in checkpoint.items():
            current = self.sessions.get(session_id)
            if current is not None:
                for alert_id in current.alert_ids:
                    self.alerts.pop(alert_id, None)
            self.alerts.update(alerts)
            if snapshot is None:
                self.sessions.pop(session_id, None)
            else:
                restored = snapshot.restore(recover_interrupted=False)
                if current is None:
                    self.sessions[session_id] = restored
                else:
                    for attribute in fields(SessionRecord):
                        if attribute.name != "turn_lock":
                            setattr(current, attribute.name, getattr(restored, attribute.name))

    @contextmanager
    def transaction(self, *session_ids: str):
        """Mutate and checkpoint selected sessions atomically under self.lock."""
        checkpoint = self.checkpoint(*session_ids)
        try:
            yield
            self.persist(*session_ids)
        except BaseException:
            self.restore(checkpoint)
            raise

    @classmethod
    def load(cls, plans_dir: Path, database: SessionDatabase | None = None) -> "Store":
        plans = [load_plan(path) for path in sorted(plans_dir.glob("*.json"))]
        return cls({plan.client.id: plan for plan in plans}, database)
