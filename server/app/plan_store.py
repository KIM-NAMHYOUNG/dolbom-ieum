"""Support-plan overlays share the conversation database without changing fixture files."""

from threading import Lock

from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool
from sqlmodel import Field, Session, SQLModel, create_engine, select, update

from app.domain.models import Strict, SupportPlan


class ClientPlanView(Strict):
    plan: SupportPlan
    revision: int


class ClientPlanRow(SQLModel, table=True):
    __tablename__ = "client_plans"

    client_id: str = Field(primary_key=True)
    revision: int
    payload: str


class PlanStore:
    def __init__(self, engine: Engine | None):
        self.lock = Lock()
        self.owns_engine = engine is None
        self.engine = engine if engine is not None else create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(self.engine, tables=[ClientPlanRow.__table__])

    def close(self) -> None:
        if self.owns_engine:
            self.engine.dispose()

    @staticmethod
    def _view(row: ClientPlanRow) -> ClientPlanView:
        plan = SupportPlan.model_validate_json(row.payload)
        if plan.client.id != row.client_id or row.revision < 1:
            raise ValueError("Invalid saved support plan")
        return ClientPlanView(plan=plan, revision=row.revision)

    def overlay(self, plans: dict[str, SupportPlan]) -> dict[str, SupportPlan]:
        with self.lock, Session(self.engine) as db:
            saved = [self._view(row) for row in db.exec(select(ClientPlanRow))]
            return {**plans, **{entry.plan.client.id: entry.plan for entry in saved}}

    def get(self, client_id: str) -> ClientPlanView | None:
        with self.lock, Session(self.engine) as db:
            row = db.get(ClientPlanRow, client_id)
            return self._view(row) if row is not None else None

    def create(self, plan: SupportPlan) -> ClientPlanView | None:
        with self.lock, Session(self.engine) as db:
            db.add(ClientPlanRow(client_id=plan.client.id, revision=1, payload=plan.model_dump_json()))
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                return None
            return ClientPlanView(plan=plan, revision=1)

    def replace(self, plan: SupportPlan, expected_revision: int) -> ClientPlanView | None:
        """CAS also protects two processes and the first edit of a fixture-only plan."""
        revision = expected_revision + 1
        with self.lock, Session(self.engine) as db:
            result = db.exec(update(ClientPlanRow).where(
                ClientPlanRow.client_id == plan.client.id,
                ClientPlanRow.revision == expected_revision,
            ).values(revision=revision, payload=plan.model_dump_json()))
            if result.rowcount == 1:
                db.commit()
                return ClientPlanView(plan=plan, revision=revision)
            if expected_revision != 1 or db.get(ClientPlanRow, plan.client.id) is not None:
                db.rollback()
                return None
            # Fixture plans have revision 1 until their first durable edit.
            db.add(ClientPlanRow(client_id=plan.client.id, revision=revision, payload=plan.model_dump_json()))
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                return None
            return ClientPlanView(plan=plan, revision=revision)
