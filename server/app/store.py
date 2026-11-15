from dataclasses import dataclass, field
from pathlib import Path
from threading import Lock
from typing import Literal

from app.dialogue.machine import AgendaItem, DialogueState
from app.domain.models import Alert, Fact, Session, SupportPlan
from app.domain.registry import load_plan

ExtractionStatus = Literal["not_started", "pending", "done", "failed", "skipped"]


@dataclass
class SessionRecord:
    session: Session
    dialogue: DialogueState
    agenda: tuple[AgendaItem, ...]
    alerts: list[Alert] = field(default_factory=list)
    facts: list[Fact] = field(default_factory=list)
    rejected_facts: int = 0
    extraction: ExtractionStatus = "not_started"
    extraction_note: str | None = None
    phrasing_sources: dict[int, str] = field(default_factory=dict)
    extracting: bool = False
    # Serializes one session's turns while the store lock is released for LLM phrasing.
    # Take it before Store.lock, never while holding Store.lock.
    turn_lock: Lock = field(default_factory=Lock, repr=False, compare=False)


class Store:
    def __init__(self, plans: dict[str, SupportPlan]):
        self.lock = Lock()
        self.plans = plans
        self.sessions: dict[str, SessionRecord] = {}
        self.alerts: list[Alert] = []

    @classmethod
    def load(cls, plans_dir: Path) -> "Store":
        plans = [load_plan(path) for path in sorted(plans_dir.glob("*.json"))]
        return cls({plan.client.id: plan for plan in plans})
