from fastapi import APIRouter, Request

from app.client_plans import ClientPlanService, PlanInput, PlanUpdate
from app.plan_store import ClientPlanView


router = APIRouter(prefix="/api", tags=["client plans"])


def service(request: Request) -> ClientPlanService:
    return request.app.state.clientplan_service


@router.get("/clients/{client_id}/plan", response_model=ClientPlanView)
def get_plan(client_id: str, request: Request):
    return service(request).get(client_id)


@router.post("/clients", response_model=ClientPlanView, status_code=201)
def create_client(body: PlanInput, request: Request):
    return service(request).create(body)


@router.patch("/clients/{client_id}/plan", response_model=ClientPlanView)
def update_plan(client_id: str, body: PlanUpdate, request: Request):
    return service(request).update(client_id, body)
