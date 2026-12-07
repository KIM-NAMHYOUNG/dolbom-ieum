"""Today's welfare tip for a client, and the tips someone asked to hear more about."""

from fastapi import APIRouter, HTTPException, Request

from app.api import invoke, service
from app.dialogue.service import CheckinService, UnknownClient
from app.domain.welfare import WelfareOffer, offer_in

router = APIRouter(prefix="/api", tags=["welfare"])


def open_requests(checkin: CheckinService) -> list[WelfareOffer]:
    """Replies staff still have to act on, oldest first. The caller must hold Store.lock."""
    return [offer for offer in checkin.welfare_offers()
            if offer.answer in ("yes", "unclear") and offer.handled_at is None]


def _client(checkin: CheckinService, client_id: str):
    with checkin.store.lock:
        if client_id not in checkin.store.plans:
            raise UnknownClient(client_id)
        return {"today": checkin.welfare_today(client_id)[0], "source": checkin.welfare.source,
                "url": checkin.welfare.url, "offers": checkin.welfare_offers(client_id)[::-1]}


def _handle(checkin: CheckinService, session_id: str) -> WelfareOffer:
    record = checkin._locked_record(session_id)
    with record.turn_lock, checkin.store.lock:
        if offer_in(record, checkin.welfare) is None:
            raise HTTPException(404, "복지 안내 기록이 없습니다.")
        if record.welfare_handled_at is None:
            with checkin.store.transaction(session_id):
                record.welfare_handled_at = checkin.clock()
        return offer_in(record, checkin.welfare)


@router.get("/clients/{client_id}/welfare")
def client_welfare(client_id: str, request: Request):
    return invoke(_client, service(request), client_id)


@router.get("/welfare/requests")
def welfare_requests(request: Request) -> list[WelfareOffer]:
    checkin = service(request)
    with checkin.store.lock:
        return open_requests(checkin)


@router.post("/welfare/requests/{session_id}/handled")
def handle_request(session_id: str, request: Request) -> WelfareOffer:
    return invoke(_handle, service(request), session_id)
