from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import StringConstraints
from typing import Annotated

from app.dialogue.machine import DialogueEnded
from app.dialogue.service import CheckinService, InvalidReply, UnknownClient, UnknownSession
from app.domain.models import Strict

router = APIRouter(prefix="/api")


class StartRequest(Strict):
    client_id: str


class ReplyRequest(Strict):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


def invoke(function, *args):
    try:
        return function(*args)
    except (UnknownClient, UnknownSession) as exc:
        raise HTTPException(404, "Not found") from exc
    except DialogueEnded as exc:
        raise HTTPException(409, "Session has ended") from exc
    except InvalidReply as exc:
        raise HTTPException(422, str(exc)) from exc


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
def clients(request: Request):
    return service(request).clients()


@router.get("/clients/{client_id}/sessions")
def client_sessions(client_id: str, request: Request):
    return invoke(service(request).sessions, client_id)


@router.post("/sessions")
def start(body: StartRequest, request: Request):
    return invoke(service(request).start, body.client_id)


@router.get("/sessions/{session_id}")
def view(session_id: str, request: Request):
    return invoke(service(request).view, session_id)


@router.post("/sessions/{session_id}/reply")
def reply(session_id: str, body: ReplyRequest, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(checkin.reply, session_id, body.text), background, checkin)


@router.post("/sessions/{session_id}/no-response")
def no_response(session_id: str, request: Request, background: BackgroundTasks):
    checkin = service(request)
    return schedule(invoke(checkin.no_response, session_id), background, checkin)


@router.get("/alerts")
def alerts(request: Request, client_id: str | None = None):
    return service(request).alerts(client_id)
