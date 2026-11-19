from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse
from pydantic import Field, StringConstraints

from app.domain.models import RecordDraft, Strict
from app.draft_export import render_record
from app.drafts import DraftConflict, DraftNotFound, DraftService, InvalidDraftRequest


router = APIRouter(prefix="/api", tags=["monitoring records"])


class DraftPeriodRequest(Strict):
    period_start: date
    period_end: date


class DraftRevisionRequest(Strict):
    revision: int = Field(ge=1, strict=True)


class DraftSentenceEdit(Strict):
    id: str
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class DraftEditRequest(DraftRevisionRequest):
    sentences: list[DraftSentenceEdit] = Field(min_length=1)


def draft_service(request: Request) -> DraftService:
    return request.app.state.draft_service


def invoke(function, *args):
    try:
        return function(*args)
    except DraftNotFound as exc:
        raise HTTPException(404, str(exc)) from exc
    except DraftConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except InvalidDraftRequest as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/clients/{client_id}/drafts")
def list_drafts(client_id: str, service: Annotated[DraftService, Depends(draft_service)]) -> list[RecordDraft]:
    return invoke(service.list, client_id)


@router.post("/clients/{client_id}/drafts")
def create_draft(client_id: str, body: DraftPeriodRequest,
                 service: Annotated[DraftService, Depends(draft_service)]) -> RecordDraft:
    return invoke(service.create, client_id, body.period_start, body.period_end)


@router.get("/drafts/{draft_id}")
def get_draft(draft_id: str, service: Annotated[DraftService, Depends(draft_service)]) -> RecordDraft:
    return invoke(service.get, draft_id)


@router.patch("/drafts/{draft_id}")
def edit_draft(draft_id: str, body: DraftEditRequest,
               service: Annotated[DraftService, Depends(draft_service)]) -> RecordDraft:
    edits = {sentence.id: sentence.text for sentence in body.sentences}
    if len(edits) != len(body.sentences):
        raise HTTPException(422, "같은 문장을 여러 번 수정할 수 없어요.")
    return invoke(service.edit, draft_id, body.revision, edits)


@router.post("/drafts/{draft_id}/approve")
def approve_draft(draft_id: str, body: DraftRevisionRequest,
                  service: Annotated[DraftService, Depends(draft_service)]) -> RecordDraft:
    return invoke(service.approve, draft_id, body.revision)


@router.get("/drafts/{draft_id}/source-status")
def draft_source_status(draft_id: str, service: Annotated[DraftService, Depends(draft_service)]):
    return invoke(service.source_status, draft_id)


@router.post("/drafts/{draft_id}/refresh")
def refresh_draft(draft_id: str, body: DraftRevisionRequest,
                  service: Annotated[DraftService, Depends(draft_service)]) -> RecordDraft:
    return invoke(service.refresh, draft_id, body.revision)


def _attachment(html: str, filename: str) -> HTMLResponse:
    return HTMLResponse(html, headers={
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    })


@router.get("/drafts/{draft_id}/export", response_class=HTMLResponse)
def export_draft(draft_id: str, service: Annotated[DraftService, Depends(draft_service)],
                 revision: Annotated[int | None, Query(ge=1)] = None) -> HTMLResponse:
    draft = invoke(service.get_revision, draft_id, revision)
    return _attachment(render_record(draft, service.registry),
                       f"monitoring-record-{draft.period_start}-{draft.period_end}-v{draft.generation}-{draft.status}.html")


