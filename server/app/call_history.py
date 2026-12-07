"""Staff call history: one row per call or standalone check-in, without transcripts."""

from datetime import datetime
from typing import Literal

from app.call_store import CallRecord
from app.domain.models import Strict
from app.domain.registry import Registry
from app.interview_review import list_review_status
from app.store import SessionRecord
from app.telephony import CallService


class HistoryRow(Strict):
    call_id: str | None
    session_id: str | None
    client_id: str
    alias: str
    channel: Literal["web", "demo", "checkin", "visit"]
    occurred_at: datetime | None
    state: Literal["scheduled", "queued", "ringing", "in_progress", "completed", "stopped", "escalated", "no_answer", "cancelled"]
    review_status: Literal["pending", "draft", "approved"] | None


def _row(alias: str, client_id: str, call: CallRecord | None, record: SessionRecord | None,
         registry: Registry) -> HistoryRow:
    session = record.session if record else None
    state = session.state if session else call.status
    if call and state == "queued" and call.scheduled_for is not None:
        state = "scheduled"
    at = session.started_at if session else None
    if call and at is None:
        at = call.started_at or call.scheduled_for or call.created_at
    return HistoryRow(
        call_id=call.id if call else None, session_id=session.id if session else None,
        client_id=client_id, alias=alias, channel=call.mode if call else "visit" if session.interviewer else "checkin",
        occurred_at=at, state=state, review_status=list_review_status(record, registry) if record else None,
    )


def call_history(phone: CallService) -> list[HistoryRow]:
    store = phone.checkin.store
    registry = phone.checkin.registry
    # Same lock order as call start/end. A just-answered call and its session
    # must not appear as two records while the call transaction is committing.
    with phone.lock:
        calls = phone.database.all()
        with store.lock:
            aliases = {cid: plan.client.alias for cid, plan in store.plans.items() if plan.client.alias.strip()}
            rows = []
            linked = set()
            for call in calls:
                record = store.sessions.get(call.session_id) if call.session_id else None
                if record and record.session.client_id != call.client_id:
                    record = None
                if record:
                    linked.add(record.session.id)
                rows.append(_row(aliases.get(call.client_id, "미등록 대상자"), call.client_id, call, record, registry))
            for sid, record in store.sessions.items():
                if sid not in linked:
                    cid = record.session.client_id
                    rows.append(_row(aliases.get(cid, "미등록 대상자"), cid, None, record, registry))
    return sorted(rows, key=lambda row: (
        row.occurred_at.timestamp() if row.occurred_at else float("-inf"), row.call_id or row.session_id,
    ), reverse=True)
