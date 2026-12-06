from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from pydantic import StringConstraints
from typing import Annotated, Literal
from uuid import UUID

from app.dialogue.machine import DialogueEnded
from app.dialogue.preparation import PreparationBusy, PreparationConflict
from app.dialogue.service import (
    CheckinService, InvalidAlertTransition, InvalidExtractionRetry, InvalidReply,
    UnknownAlert, UnknownClient, UnknownSession,
)
from app.domain.models import Alert, AlertStatus, CallAlert, Strict, UpcomingCheckin

router = APIRouter(prefix="/api")


class StartRequest(Strict):
    client_id: str


class ReplyRequest(Strict):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    prepared_id: UUID | None = None


class PrepareReplyRequest(ReplyRequest):
    prepared_id: UUID
    expected_turn: int


class AlertStatusRequest(Strict):
    status: Literal[AlertStatus.ACKNOWLEDGED, AlertStatus.RESOLVED]


def invoke(function, *args):
    try:
        return function(*args)
    except (UnknownAlert, UnknownClient, UnknownSession) as exc:
        raise HTTPException(404, "Not found") from exc
    except DialogueEnded as exc:
        raise HTTPException(409, "Session has ended") from exc
    except InvalidReply as exc:
        raise HTTPException(422, str(exc)) from exc
    except InvalidAlertTransition as exc:
        raise HTTPException(409, "Invalid alert status transition") from exc
    except InvalidExtractionRetry as exc:
        raise HTTPException(409, str(exc)) from exc
    except PreparationConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except PreparationBusy as exc:
        raise HTTPException(503, str(exc)) from exc


def service(request: Request) -> CheckinService:
    return request.app.state.service


def schedule(view, background: BackgroundTasks, checkin: CheckinService):
    if not view["awaiting_reply"] and view["extraction"] == "pending":
        background.add_task(checkin.run_extraction, view["id"])
    return view


@router.get("/domains")
def domains(request: Request):
    return [d.model_dump(mode="json") for d in request.app.state.registry.values()]


@router.get("/clients")
def clients(request: Request, response: Response):
    response.headers["X-TTS-Playback"] = "stream" if request.app.state.settings.streams_speech else "buffered"
    return service(request).clients()


@router.get("/clients/{client_id}/sessions")
def client_sessions(client_id: str, request: Request):
    return invoke(service(request).sessions, client_id)


@router.get("/upcoming-checkins")
def upcoming_checkins(request: Request) -> list[UpcomingCheckin]:
    return service(request).upcoming_checkins()


@router.post("/sessions")
def start(body: StartRequest, request: Request):
    return invoke(service(request).start, body.client_id)


@router.get("/sessions/{session_id}")
def view(session_id: str, request: Request):
    return invoke(service(request).view, session_id)


@router.post("/sessions/{session_id}/reply")
def reply(session_id: str, body: ReplyRequest, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(checkin.reply, session_id, body.text,
                           str(body.prepared_id) if body.prepared_id else None), background, checkin)


@router.post("/sessions/{session_id}/prepare-reply")
def prepare_reply(session_id: str, body: PrepareReplyRequest, request: Request):
    return invoke(service(request).prepare_reply, session_id, body.text, body.expected_turn, str(body.prepared_id))


@router.delete("/sessions/{session_id}/prepare-reply/{prepared_id}", status_code=204)
def cancel_preparation(session_id: str, prepared_id: UUID, request: Request):
    invoke(service(request).cancel_preparation, session_id, str(prepared_id))
    cancel = getattr(request.app.state, "cancel_prepared_speech", None)
    if cancel is not None:
        cancel(str(prepared_id))


@router.post("/sessions/{session_id}/no-response")
def no_response(session_id: str, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(checkin.no_response, session_id), background, checkin)


@router.post("/sessions/{session_id}/end")
def end_session(session_id: str, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(checkin.end, session_id), background, checkin)


@router.post("/sessions/{session_id}/retry-extraction")
def retry_extraction(session_id: str, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(checkin.retry_extraction, session_id), background, checkin)


@router.get("/alerts")
def alerts(request: Request, client_id: str | None = None):
    calls = request.app.state.call_service.alerts(client_id)
    return [*(alert.model_dump(mode="json") for alert in calls), *service(request).alerts(client_id)]


@router.patch("/alerts/{alert_id}", response_model=Alert | CallAlert)
def update_alert(alert_id: str, body: AlertStatusRequest, request: Request):
    phone = request.app.state.call_service
    owner = phone if any(alert.id == alert_id for alert in phone.alerts()) else service(request)
    return invoke(owner.update_alert, alert_id, body.status)
