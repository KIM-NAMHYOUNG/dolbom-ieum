"""Validated synthetic-demo client registration and support-plan editing."""

from typing import Annotated

from fastapi import HTTPException
from pydantic import Field, StringConstraints, model_validator

from app.domain.models import Client, DomainId, Medication, ServiceLink, Strict, SupportPlan, Weekday
from app.domain.registry import Registry
from app.plan_store import ClientPlanView, PlanStore
from app.store import Store


Text80 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Text120 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Text300 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Goal = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class PlanClientInput(Client):
    id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]
    alias: Text80
    age_band: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    living: Text120
    baseline_adl: dict[Text80, Text300] = Field(default_factory=dict, max_length=30)


class PlanServiceInput(ServiceLink):
    kind: Text80
    provider: Text120
    per_week: int = Field(ge=0, le=21, strict=True)


class PlanMedicationInput(Medication):
    name: Text80
    schedule: Text300


class PlanInput(SupportPlan):
    client: PlanClientInput
    goals: list[Goal] = Field(min_length=1, max_length=20)
    services: list[PlanServiceInput] = Field(default_factory=list, max_length=20)
    medications: list[PlanMedicationInput] = Field(default_factory=list, max_length=20)
    focus_domains: list[DomainId] = Field(default_factory=list, max_length=10)
    checkin_weekdays: list[Weekday] = Field(default_factory=list, max_length=7)

    @model_validator(mode="after")
    def distinct_choices(self):
        if len(set(self.focus_domains)) != len(self.focus_domains):
            raise ValueError("중점 영역은 한 번씩 선택해 주세요.")
        if len(set(self.checkin_weekdays)) != len(self.checkin_weekdays):
            raise ValueError("안부 요일은 한 번씩 선택해 주세요.")
        return self


class PlanUpdate(Strict):
    revision: int = Field(ge=1, strict=True)
    plan: PlanInput


class ClientPlanService:
    def __init__(self, store: Store, database: PlanStore, registry: Registry):
        self.store = store
        self.database = database
        self.registry = registry

    def _validate(self, plan: PlanInput) -> SupportPlan:
        if any(domain not in self.registry for domain in plan.focus_domains):
            raise HTTPException(422, "등록된 중점 영역을 선택해 주세요.")
        # Text remains plan data. The dialogue planner still selects trusted catalog questions.
        return SupportPlan.model_validate(plan.model_dump())

    def get(self, client_id: str) -> ClientPlanView:
        with self.store.lock:
            saved = self.database.get(client_id)
            if saved is not None:
                self.store.plans[client_id] = saved.plan
                return saved
            plan = self.store.plans.get(client_id)
            if plan is None:
                raise HTTPException(404, "대상자를 찾을 수 없어요.")
            return ClientPlanView(plan=plan, revision=1)

    def create(self, plan: PlanInput) -> ClientPlanView:
        candidate = self._validate(plan)
        with self.store.lock:
            if candidate.client.id in self.store.plans:
                raise HTTPException(409, "이미 등록된 대상자 ID예요. 다른 ID를 사용해 주세요.")
            saved = self.database.create(candidate)
            if saved is None:
                raise HTTPException(409, "이미 등록된 대상자 ID예요. 다른 ID를 사용해 주세요.")
            self.store.plans[candidate.client.id] = candidate
            return saved

    def update(self, client_id: str, body: PlanUpdate) -> ClientPlanView:
        if body.plan.client.id != client_id:
            raise HTTPException(422, "대상자 ID는 변경할 수 없어요.")
        candidate = self._validate(body.plan)
        with self.store.lock:
            current = self.database.get(client_id)
            if current is None and client_id not in self.store.plans:
                raise HTTPException(404, "대상자를 찾을 수 없어요.")
            saved = self.database.replace(candidate, body.revision)
            if saved is None:
                if current is not None:
                    self.store.plans[client_id] = current.plan
                raise HTTPException(409, "다른 수정이 반영됐어요. 입력 내용을 확인한 뒤 최신 계획을 불러와 주세요.")
            self.store.plans[client_id] = candidate
            return saved
