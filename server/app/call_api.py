from uuid import UUID
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import AwareDatetime, Field, StringConstraints

from app.call_history import HistoryRow, call_history
from app.call_store import CallConflict, CallDetail, CallRecord
from app.dialogue.machine import DialogueEnded
from app.dialogue.service import InvalidReply, UnknownClient, UnknownSession
from app.domain.models import Strict
from app.telephony import CallService, DemoCallsDisabled, InvalidCallSchedule, UnknownCall


router = APIRouter(prefix='/api',tags=['phone calls'])


class CreateDemoCall(Strict):
    request_id: UUID


class CreateWebCall(CreateDemoCall):
    scheduled_for: AwareDatetime | None = None


class CallRevision(Strict):
    revision: int = Field(ge=1)


class CallReply(CallRevision):
    text: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=500)]


def service(request: Request) -> CallService:
    return request.app.state.call_service


def invoke(function,*args):
    try:
        return function(*args)
    except (UnknownCall,UnknownClient,UnknownSession) as exc:
        raise HTTPException(404,'통화 또는 대상자를 찾을 수 없어요.') from exc
    except (CallConflict,DialogueEnded) as exc:
        raise HTTPException(409,str(exc) or '이미 종료된 안부예요.') from exc
    except DemoCallsDisabled as exc:
        raise HTTPException(403,str(exc)) from exc
    except (InvalidReply,InvalidCallSchedule) as exc:
        raise HTTPException(422,str(exc)) from exc


def schedule(detail: CallDetail,background: BackgroundTasks,phone: CallService):
    if detail.session and not detail.session['awaiting_reply'] and detail.session['extraction']=='pending':
        background.add_task(phone.checkin.run_extraction,detail.session['id'])
    return detail


@router.get('/telephony/status')
def status(request: Request):
    return service(request).status()


@router.get('/clients/{client_id}/calls',response_model=list[CallRecord])
def list_calls(client_id: str,request: Request):
    return invoke(service(request).list,client_id)


@router.get('/call-history', response_model=list[HistoryRow])
def list_history(request: Request):
    return call_history(service(request))


@router.post('/clients/{client_id}/calls/demo',response_model=CallDetail)
def create_call(client_id: str,body: CreateDemoCall,request: Request):
    return invoke(service(request).create_demo,client_id,str(body.request_id))


@router.post('/clients/{client_id}/calls/web',response_model=CallDetail)
def create_web_call(client_id: str,body: CreateWebCall,request: Request):
    return invoke(service(request).create_web,client_id,str(body.request_id),body.scheduled_for)


@router.get('/calls/{call_id}',response_model=CallDetail)
def get_call(call_id: str,request: Request):
    return invoke(service(request).get,call_id)


@router.post('/calls/{call_id}/start',response_model=CallDetail)
def start_call(call_id: str,body: CallRevision,request: Request):
    return invoke(service(request).start,call_id,body.revision)


@router.post('/calls/{call_id}/ring',response_model=CallDetail)
def ring_call(call_id: str,body: CallRevision,request: Request):
    return invoke(service(request).ring,call_id,body.revision)


@router.post('/calls/{call_id}/missed',response_model=CallDetail)
def missed_call(call_id: str,body: CallRevision,request: Request):
    return invoke(service(request).missed,call_id,body.revision)


@router.post('/calls/{call_id}/decline',response_model=CallDetail)
def decline_call(call_id: str,body: CallRevision,request: Request):
    return invoke(service(request).decline,call_id,body.revision)


@router.post('/calls/{call_id}/reply',response_model=CallDetail)
def reply(call_id: str,body: CallReply,request: Request,background: BackgroundTasks):
    phone = service(request)
    return schedule(invoke(phone.reply,call_id,body.revision,body.text),background,phone)


@router.post('/calls/{call_id}/end',response_model=CallDetail)
def end_call(call_id: str,body: CallRevision,request: Request,background: BackgroundTasks):
    phone = service(request)
    return schedule(invoke(phone.end,call_id,body.revision),background,phone)


@router.post('/calls/{call_id}/no-response',response_model=CallDetail)
def no_response(call_id: str,body: CallRevision,request: Request,background: BackgroundTasks):
    phone = service(request)
    return schedule(invoke(phone.no_response,call_id,body.revision),background,phone)
