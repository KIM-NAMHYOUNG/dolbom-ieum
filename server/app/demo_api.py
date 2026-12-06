from fastapi import APIRouter, HTTPException, Request
from pydantic import StrictBool

from app.demo_runtime import DemoInitializationError, DemoResetConflict
from app.domain.models import Strict


router = APIRouter(prefix="/api/demo", tags=["synthetic demo"])


class DemoResetRequest(Strict):
    confirm: StrictBool


@router.get("/status")
def demo_status(request: Request):
    return request.app.state.demo_runtime.status()


@router.post("/reset")
def reset_demo(body: DemoResetRequest, request: Request):
    if not body.confirm:
        raise HTTPException(422, "새 시연 공간으로 초기화할 때 확인을 선택해 주세요.")
    try:
        return request.app.state.demo_runtime.reset()
    except DemoResetConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except DemoInitializationError as exc:
        raise HTTPException(503, str(exc)) from exc
