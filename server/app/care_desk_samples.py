"""Install explicitly requested fictional interviews into a persistent local workspace."""

import argparse
from datetime import datetime, timedelta
from pathlib import Path
from typing import Literal

import yaml
from pydantic import Field, StrictBool, StrictInt, StrictStr
from sqlalchemy import text
from sqlmodel import Session as DatabaseSession

from app.call_store import CallEvent, CallRecord, CallRow, CallStore
from app.client_plans import PlanInput
from app.dialogue.machine import AgendaItem, DialogueState, Ended
from app.domain.changes import KOREA_TIME
from app.domain.models import (
    Certainty, DomainId, DraftStatus, InterviewReview, ObservationPeriod, Session,
    SessionState, Speaker, Strict, Turn,
)
from app.domain.registry import Registry, load_registry
from app.facts.checks import ExtractedFact, screen
from app.interview_review import _source_rows
from app.plan_store import ClientPlanRow, PlanStore
from app.questionnaire import QuestionBank, load_question_bank
from app.session_store import ConversationRow, SavedSession, SessionDatabase
from app.store import SessionRecord, Store


class Exchange(Strict):
    domain: DomainId
    item: str
    question: str
    answer: str = Field(min_length=1)
    value: StrictBool | StrictInt | StrictStr | None
    certainty: Certainty
    period: ObservationPeriod = ObservationPeriod.SINCE_LAST


class Visit(Strict):
    id: str = Field(pattern=r"^demo-care-[a-z0-9-]+$")
    client_id: str
    hours_ago: int = Field(ge=1)
    review: Literal["pending", "draft", "approved"]
    note: str
    exchanges: list[Exchange] = Field(min_length=1)


class Samples(Strict):
    clients: list[PlanInput]
    visits: list[Visit]


def _build_visit(visit: Visit, as_of: datetime, bank: QuestionBank, registry: Registry):
    started = as_of.replace(second=0, microsecond=0) - timedelta(hours=visit.hours_ago)
    turns = []
    asked = {}
    observations = []
    for entry in visit.exchanges:
        standard = bank.by_text(entry.question)
        if not standard or (standard.domain, standard.item) != (entry.domain, entry.item):
            raise ValueError(f"Unregistered question in {visit.id}: {entry.question}")
        index = len(turns)
        at = started + timedelta(seconds=index * 8)
        asked[index] = AgendaItem(entry.domain, entry.question, entry.item, period=entry.period,
                                 question_id=standard.id, questionnaire_version=bank.version,
                                 source_ids=tuple(ref.source_id for ref in standard.refs))
        turns.extend([
            Turn(index=index, speaker=Speaker.AI, text=entry.question, at=at),
            Turn(index=index + 1, speaker=Speaker.ELDER, text=entry.answer, at=at + timedelta(seconds=6)),
        ])
        observations.append(ExtractedFact(domain=entry.domain, item=entry.item, value=entry.value,
                                          certainty=entry.certainty, period=entry.period,
                                          evidence_turn=index + 1, evidence_quote=entry.answer))
    ended = turns[-1].at + timedelta(seconds=10)
    turns.append(Turn(index=len(turns), speaker=Speaker.AI, text="오늘 말씀 고맙습니다. 다음에 또 연락드릴게요.", at=ended))
    session = Session(id=visit.id, client_id=visit.client_id, state=SessionState.COMPLETED,
                      started_at=started, ended_at=ended, turns=turns)
    checked = screen(observations, session, registry)
    if checked.rejected:
        raise ValueError(f"Invalid evidence in {visit.id}: {checked.rejected[0].reason}")
    record = SessionRecord(session=session, dialogue=DialogueState(Ended(session.state)),
                           agenda=tuple(asked.values()), asked_items=asked, facts=checked.kept, extraction="done")
    if visit.review != "pending":
        approved = visit.review == "approved"
        rows = _source_rows(record, registry) if approved else []
        record.interview_review = InterviewReview(
            version=1, status=DraftStatus(visit.review), note=visit.note, summaries={},
            approved_at=ended + timedelta(minutes=12) if approved else None,
            approved_rows=[row.model_copy(update={"editable": False}) for row in rows] if approved else None,
        )
    call = CallRecord(
        id=f"call-{visit.id}", client_id=visit.client_id, session_id=visit.id, status="completed",
        created_at=started, started_at=started, ended_at=ended, last_turn_index=turns[-1].index,
        duration_seconds=int((ended - started).total_seconds()),
        events=[CallEvent(id=f"{visit.id}-{kind}", type=kind, at=at, note=note) for kind, at, note in (
            ("connected", started, "시연용 가상 면담을 시작했어요."),
            ("completed", ended, "시연용 가상 면담을 마쳤어요."),
        )],
    )
    return record, call


def install_care_desk_samples(store: Store, plans_database: PlanStore, calls_database: CallStore,
                              registry: Registry, data_dir: Path, *, as_of: datetime) -> int:
    if as_of.utcoffset() is None or plans_database.engine is not calls_database.engine:
        raise ValueError("Samples require an aware timestamp and a shared workspace database")
    samples = Samples.model_validate(yaml.safe_load((data_dir / "demo/care_desk.yaml").read_text(encoding="utf-8")))
    bank = load_question_bank(data_dir / "question-references.yaml", registry)
    plans = {plan.client.id: plan for plan in samples.clients}
    visits = [_build_visit(visit, as_of, bank, registry) for visit in samples.visits]
    if (len(plans) != len(samples.clients) or any(not cid.startswith("demo-care-") for cid in plans)
            or len({call.id for _, call in visits}) != len(visits)
            or {call.client_id for _, call in visits} != set(plans)):
        raise ValueError("Invalid or duplicate sample identities")

    added = {}
    with calls_database.lock, store.lock, DatabaseSession(calls_database.engine) as db:
        # Serialize imports from two CLI processes. Only insert previously absent, reserved IDs.
        db.execute(text("BEGIN IMMEDIATE"))
        installed_clients = set()
        for record, call in visits:
            existing = db.get(CallRow, call.id)
            saved = db.get(ConversationRow, call.session_id)
            if existing or saved:
                if not (existing and saved and existing.creation_key == call.id
                        and existing.session_id == call.session_id and existing.client_id == call.client_id):
                    raise ValueError(f"Sample identity already in use: {call.id}")
                installed_clients.add(call.client_id)
                continue
            db.add(CallRow(id=call.id, creation_key=call.id, client_id=call.client_id,
                           session_id=call.session_id, revision=call.revision, payload=call.model_dump_json()))
            added[call.session_id] = record
        for cid, plan in plans.items():
            existing = db.get(ClientPlanRow, cid)
            if existing or cid in store.plans:
                if cid not in installed_clients:
                    raise ValueError(f"Sample client ID already in use: {cid}")
                continue
            db.add(ClientPlanRow(client_id=cid, revision=1, payload=plan.model_dump_json()))
        CallStore._sessions(db, {sid: (SavedSession.capture(record), []) for sid, record in added.items()})
        db.commit()
        store.sessions.update(added)
        for cid, plan in plans.items():
            store.plans.setdefault(cid, plan)
    return len(added)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True, help="Existing local sessions SQLite file")
    args = parser.parse_args()
    if not args.database.is_file():
        parser.error("Select an existing workspace sessions database")
    data = Path(__file__).resolve().parents[2] / "data"
    database = SessionDatabase(args.database)
    try:
        store = Store.load(data / "plans", database)
        plans = PlanStore(database.engine)
        store.plans = plans.overlay(store.plans)
        count = install_care_desk_samples(store, plans, CallStore(database.engine), load_registry(data / "domains.yaml"),
                                          data, as_of=datetime.now(KOREA_TIME))
        print(f"Installed {count} fictional interviews.")
    finally:
        database.close()


if __name__ == "__main__":
    main()
