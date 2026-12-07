"""Where each client stands between applying and monitoring, and which step is late."""

from calendar import monthrange
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from enum import StrEnum
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, HTTPException, Request
from pydantic import TypeAdapter
from sqlalchemy.engine import Engine
from sqlalchemy.pool import StaticPool
from sqlmodel import Field, Session, SQLModel, create_engine
import yaml

from app.domain.changes import KOREA_TIME
from app.domain.models import DraftStatus, Strict
from app.welfare_api import open_requests

router = APIRouter(prefix="/api", tags=["care process"])


class Step(StrEnum):
    APPLIED = "applied"
    SURVEYED = "surveyed"
    REFERRED = "referred"
    JUDGED = "judged"
    PLANNED = "planned"
    SERVICED = "serviced"


@dataclass(frozen=True)
class StepSpec:
    id: Step
    label: str
    owner: str
    workdays: int | None = None  # After the step before it.
    page: int | None = None


# Limits from the 2026 guide. The survey's 5 days count the day of receipt, so 4 remain.
STEPS = (
    StepSpec(Step.APPLIED, "신청", "읍·면·동"),
    StepSpec(Step.SURVEYED, "사전조사", "읍·면·동", 4, 48),
    StepSpec(Step.REFERRED, "조사 의뢰", "읍·면·동", 3, 49),
    StepSpec(Step.JUDGED, "통합판정조사", "건강보험공단", 20, 52),
    StepSpec(Step.PLANNED, "지원계획 안내", "시·군·구", 20, 78),
    StepSpec(Step.SERVICED, "서비스 시작", "제공기관"),
)
MONITORING_MONTHS = 3  # Page 81, counted from the day the plan was explained.

Dates = dict[Step, date]
DATES = TypeAdapter(Dates)
SAMPLES = TypeAdapter(dict[str, dict[Step, int]])


class DatesEdit(Strict):
    dates: Dates


class CareProcessRow(SQLModel, table=True):
    __tablename__ = "care_process"

    client_id: str = Field(primary_key=True)
    payload: str


def load_samples(path: Path) -> dict[str, dict[Step, int]]:
    """Fictional clients' dates, as days before today."""
    return SAMPLES.validate_python(yaml.safe_load(path.read_text(encoding="utf-8")))


class CareProcessStore:
    def __init__(self, engine: Engine | None, samples: dict[str, dict[Step, int]]):
        self.samples = samples
        self.lock = Lock()
        self.owns_engine = engine is None
        self.engine = engine if engine is not None else create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(self.engine, tables=[CareProcessRow.__table__])

    def close(self) -> None:
        if self.owns_engine:
            self.engine.dispose()

    def get(self, client_id: str, today: date) -> tuple[Dates, bool]:
        """The dates, and whether they are the made-up samples."""
        with self.lock, Session(self.engine) as db:
            row = db.get(CareProcessRow, client_id)
            if row is not None:
                return DATES.validate_json(row.payload), False
        sample = self.samples.get(client_id, {})
        return {step: _workday(today - timedelta(days=days)) for step, days in sample.items()}, bool(sample)

    def save(self, client_id: str, dates: Dates) -> None:
        with self.lock, Session(self.engine) as db:
            db.merge(CareProcessRow(client_id=client_id, payload=DATES.dump_json(dates).decode()))
            db.commit()


def _workday(day: date) -> date:
    """The same day, or the Friday before a weekend."""
    return day - timedelta(days=max(0, day.weekday() - 4))


def add_workdays(start: date, days: int) -> date:
    """Skips weekends only. Public holidays still count, so a due date can come out early."""
    day = start
    while days:
        day += timedelta(days=1)
        days -= day.weekday() < 5
    return day


def add_months(start: date, months: int) -> date:
    years, month = divmod(start.month - 1 + months, 12)
    year, month = start.year + years, month + 1
    return date(year, month, min(start.day, monthrange(year, month)[1]))


def progress(dates: Dates, monitored: date | None):
    """The step to do next, the day the wait began, and its due date."""
    done = [spec for spec in STEPS if spec.id in dates]
    if not done:
        return {"next": Step.APPLIED, "since": None, "due": None}
    last = STEPS.index(done[-1])
    if last + 1 < len(STEPS):
        following, since = STEPS[last + 1], dates[done[-1].id]
        due = add_workdays(since, following.workdays) if following.workdays else None
        return {"next": following.id, "since": since, "due": due}
    planned = dates.get(Step.PLANNED, dates[Step.SERVICED])
    since = max(planned, monitored) if monitored else planned
    return {"next": "monitoring", "since": since, "due": add_months(since, MONITORING_MONTHS)}


def _today(checkin) -> date:
    return checkin.clock().astimezone(KOREA_TIME).date()


def _monitored(checkin) -> dict[str, date]:
    """Each client's latest approved interview. The caller must hold Store.lock."""
    latest: dict[str, date] = {}
    for record in checkin.store.sessions.values():
        review, session = record.interview_review, record.session
        if review and review.status == DraftStatus.APPROVED and session.started_at:
            day = session.started_at.astimezone(KOREA_TIME).date()
            latest[session.client_id] = max(day, latest.get(session.client_id, day))
    return latest


@router.get("/care-process")
def care_process(request: Request):
    checkin, store = request.app.state.service, request.app.state.care_process
    today = _today(checkin)
    with checkin.store.lock:
        names = {client_id: plan.client.alias for client_id, plan in checkin.store.plans.items()}
        monitored = _monitored(checkin)
        requests = [offer.client_id for offer in open_requests(checkin)]
    rows = []
    for client_id, alias in names.items():
        dates, sample = store.get(client_id, today)
        rows.append({"client_id": client_id, "alias": alias, "dates": dates, "sample": sample,
                     "monitored": monitored.get(client_id), "requests": requests.count(client_id),
                     **progress(dates, monitored.get(client_id))})
    return {"today": today, "steps": [asdict(spec) for spec in STEPS], "rows": rows}


@router.put("/clients/{client_id}/care-process")
def save_care_process(client_id: str, body: DatesEdit, request: Request):
    checkin = request.app.state.service
    with checkin.store.lock:
        if client_id not in checkin.store.plans:
            raise HTTPException(404, "Not found")
    ordered = [body.dates[spec.id] for spec in STEPS if spec.id in body.dates]
    if ordered != sorted(ordered) or (ordered and ordered[-1] > _today(checkin)):
        raise HTTPException(422, "날짜는 단계 순서대로, 오늘까지만 적을 수 있습니다.")
    request.app.state.care_process.save(client_id, body.dates)
    return care_process(request)
