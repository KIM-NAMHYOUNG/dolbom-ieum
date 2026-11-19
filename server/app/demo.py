from datetime import date, datetime, time, timedelta
from pathlib import Path

from pydantic import Field
import yaml

from app.dialogue.machine import DialogueState, Ended
from app.domain.changes import KOREA_TIME, evaluate_changes
from app.domain.models import Alert, AlertSource, Fact, Session, SessionState, Strict, Turn
from app.domain.registry import Registry
from app.facts.checks import ExtractedFact, screen
from app.store import SessionRecord, Store


class DemoVisit(Strict):
    id: str = Field(pattern=r"^demo-")
    days_ago: int = Field(ge=1)
    turns: list[Turn] = Field(min_length=1)
    facts: list[ExtractedFact] = Field(min_length=1)


class DemoRecords(Strict):
    client_id: str
    visits: list[DemoVisit] = Field(min_length=1)


def seed_demo_records(store: Store, registry: Registry, data_dir: Path, *, today: date) -> None:
    """Load the synthetic completed visits without running dialogue or an LLM."""
    content = (data_dir / "demo" / "c001.yaml").read_text(encoding="utf-8")
    demo = DemoRecords.model_validate(yaml.safe_load(content))
    if demo.client_id not in store.plans:
        raise ValueError(f"Demo records refer to an unknown client: {demo.client_id}")
    if len({visit.id for visit in demo.visits}) != len(demo.visits):
        raise ValueError("Demo record IDs must be unique")

    history: list[tuple[Session, list[Fact]]] = []
    records: list[tuple[SessionRecord, list[Alert]]] = []
    for visit in sorted(demo.visits, key=lambda visit: visit.days_ago, reverse=True):
        started_at = datetime.combine(today - timedelta(days=visit.days_ago), time(10), KOREA_TIME)
        turns = [turn.model_copy(update={"at": started_at + timedelta(seconds=5 * turn.index)})
                 for turn in visit.turns]
        session = Session(
            id=f"{visit.id}-{today:%Y%m%d}", client_id=demo.client_id, state=SessionState.COMPLETED,
            started_at=started_at, ended_at=turns[-1].at, turns=turns,
        )
        screened = screen(visit.facts, session, registry)
        if screened.rejected:
            reasons = ", ".join(rejected.reason for rejected in screened.rejected)
            raise ValueError(f"Rejected facts in demo record {visit.id}: {reasons}")
        facts = screened.kept
        alerts = [
            Alert(
                id=f"{session.id}-{match.rule_id}", client_id=session.client_id,
                session_id=session.id, severity=match.severity, source=AlertSource.CHANGE_RULE,
                rule_id=match.rule_id,
                evidence_quotes=[fact.evidence_quote for fact in match.evidence if fact.evidence_quote],
            )
            for match in evaluate_changes(registry, session, facts, history)
        ]
        record = SessionRecord(
            session=session, dialogue=DialogueState(Ended(session.state)), agenda=(),
            alert_ids=[alert.id for alert in alerts], facts=facts,
            extraction="done", changes_checked=True,
        )
        records.append((record, alerts))
        history.append((session, facts))

    with store.lock:
        for record, alerts in records:
            if record.session.id not in store.sessions:
                store.sessions[record.session.id] = record
                store.alerts.update((alert.id, alert) for alert in alerts)
