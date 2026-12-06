from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import HTMLResponse
from pydantic import Field, StrictBool, StringConstraints

from app.domain.models import MeetingDraft, Strict
from app.draft_api import _attachment, invoke
from app.draft_export import render_meeting
from app.meetings import MeetingService


router = APIRouter(prefix="/api", tags=["meeting materials"])
ReviewText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class MeetingCreateRequest(Strict):
    revision: int = Field(ge=1, strict=True)
    plan_review_needed: StrictBool
    sentence_ids: list[str] = Field(min_length=1, max_length=100)


class MeetingEditRequest(Strict):
    revision: int = Field(ge=1, strict=True)
    sentence_ids: list[str] = Field(min_length=1, max_length=100)
    staff_notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=6000)]
    service_review_options: list[ReviewText] = Field(min_length=1, max_length=20)


def meeting_service(request: Request) -> MeetingService:
    return request.app.state.meeting_service


@router.get("/drafts/{record_id}/meetings")
def list_meetings(record_id: str, service: Annotated[MeetingService, Depends(meeting_service)]) -> list[MeetingDraft]:
    return invoke(service.list, record_id)


@router.post("/drafts/{record_id}/meeting")
def create_meeting(record_id: str, body: MeetingCreateRequest,
                   service: Annotated[MeetingService, Depends(meeting_service)]) -> MeetingDraft:
    return invoke(service.create, record_id, body.revision, body.plan_review_needed, body.sentence_ids)


@router.get("/meeting-drafts/{meeting_id}")
def get_meeting(meeting_id: str, service: Annotated[MeetingService, Depends(meeting_service)]) -> MeetingDraft:
    return invoke(service.get, meeting_id)


@router.patch("/meeting-drafts/{meeting_id}")
def edit_meeting(meeting_id: str, body: MeetingEditRequest,
                 service: Annotated[MeetingService, Depends(meeting_service)]) -> MeetingDraft:
    return invoke(service.edit, meeting_id, body.revision, body.sentence_ids, body.staff_notes, body.service_review_options)


def _export(service: MeetingService, meeting_id: str, revision: int | None) -> HTMLResponse:
    meeting = invoke(lambda: service.get(meeting_id, revision, current=True))
    return _attachment(render_meeting(meeting), f"meeting-{meeting.period_start}-{meeting.period_end}-draft.html")


@router.get("/meeting-drafts/{meeting_id}/export", response_class=HTMLResponse)
def export_meeting(meeting_id: str, service: Annotated[MeetingService, Depends(meeting_service)],
                   revision: Annotated[int | None, Query(ge=1)] = None) -> HTMLResponse:
    return _export(service, meeting_id, revision)


@router.post("/drafts/{record_id}/meeting/export", response_class=HTMLResponse)
def create_and_export_meeting(record_id: str, body: MeetingCreateRequest,
                              service: Annotated[MeetingService, Depends(meeting_service)]) -> HTMLResponse:
    meeting = create_meeting(record_id, body, service)
    return _export(service, meeting.id, meeting.revision)
