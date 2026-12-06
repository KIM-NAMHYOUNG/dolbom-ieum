from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from app.domain.models import DraftSentence, MeetingDraft, RecordDraft
from app.drafts import DraftConflict, DraftNotFound, DraftService, InvalidDraftRequest
from app.meeting_store import MeetingSourceChanged, MeetingStore


SOURCE_CHANGED = "원본 모니터링 기록이 바뀌었어요. 최신 기록을 열고 회의 자료를 새로 만들어 주세요."


class MeetingService:
    def __init__(self, records: DraftService, meetings: MeetingStore,
                 clock: Callable[[], datetime], new_id: Callable[[], str]):
        self.records = records
        self.meetings = meetings
        self.clock = clock
        self.new_id = new_id

    def _outdated(self, meeting: MeetingDraft, source: RecordDraft) -> bool:
        latest = self.records.drafts.for_period(source.client_id, source.period_start, source.period_end)
        return meeting.source_revision != source.revision or latest is None or latest.id != source.id \
            or latest.revision != meeting.source_revision

    @staticmethod
    def _reasons(source: RecordDraft, sentence_ids: list[str]) -> list[DraftSentence]:
        wanted = set(sentence_ids)
        reasons = [sentence for sentence in source.sentences if sentence.id in wanted and sentence.fact_refs]
        if not wanted or len(wanted) != len(sentence_ids) or len(reasons) != len(wanted):
            raise InvalidDraftRequest("근거 발화가 있는 문장을 한 번씩 선택해 주세요.")
        return reasons

    def list(self, record_id: str) -> list[MeetingDraft]:
        source = self.records.get(record_id)
        return [meeting.model_copy(update={"source_outdated": self._outdated(meeting, source)})
                for meeting in self.meetings.for_record(record_id)]

    def get(self, meeting_id: str, revision: int | None = None, *, current: bool = False) -> MeetingDraft:
        meeting = self.meetings.get(meeting_id)
        if meeting is None:
            raise DraftNotFound("회의 자료를 찾을 수 없어요.")
        source = self.records.get(meeting.record_id)
        outdated = self._outdated(meeting, source)
        if current and outdated:
            raise DraftConflict(SOURCE_CHANGED)
        if revision is not None and meeting.revision != revision:
            raise DraftConflict("회의 자료의 다른 수정이 저장됐어요. 최신 자료를 다시 열어 주세요.")
        return meeting.model_copy(update={"source_outdated": outdated})

    def create(self, record_id: str, revision: int, plan_review_needed: bool,
               sentence_ids: list[str]) -> MeetingDraft:
        if not plan_review_needed:
            raise InvalidDraftRequest("담당자가 계획 변경 검토가 필요하다고 선택해 주세요.")
        source = self.records.get_revision(record_id, revision)
        reasons = self._reasons(source, sentence_ids)
        plan = self.records.store.plans.get(source.client_id)
        if plan is None:
            raise DraftNotFound("대상자를 찾을 수 없어요.")
        services = plan.services
        options = [f"{kind}의 제공 일정·횟수·지원 범위 조정이 필요한지 검토" for kind in
                   dict.fromkeys(service.kind for service in services)]
        options = options or ["대상자의 현재 필요에 맞는 돌봄 서비스 연계 여부를 검토"]
        now = self.clock()
        meeting = MeetingDraft(
            id=self.new_id(), record_id=source.id, client_id=source.client_id,
            period_start=source.period_start, period_end=source.period_end, source_revision=source.revision,
            created_at=now, updated_at=now, reasons=reasons,
            service_review_options=options, original_service_review_options=options,
        )
        try:
            return self.meetings.create(meeting)
        except MeetingSourceChanged as exc:
            raise DraftConflict(SOURCE_CHANGED) from exc

    def edit(self, meeting_id: str, revision: int, sentence_ids: list[str],
             staff_notes: str, service_review_options: list[str]) -> MeetingDraft:
        meeting = self.get(meeting_id, revision, current=True)
        source = self.records.get_revision(meeting.record_id, meeting.source_revision)
        reasons = self._reasons(source, sentence_ids)
        options = [option.strip() for option in service_review_options]
        notes = staff_notes.strip()
        if not 1 <= len(options) <= 20 or any(not option or len(option) > 2000 for option in options) or len(notes) > 6000:
            raise InvalidDraftRequest("검토 문장은 1~2,000자, 의견은 6,000자 이내로 적어 주세요.")
        if (reasons, options, notes) == (meeting.reasons, meeting.service_review_options, meeting.staff_notes):
            return meeting
        updated = meeting.model_copy(update={
            "reasons": reasons, "service_review_options": options, "staff_notes": notes,
            "service_options_edited": options != meeting.original_service_review_options,
            "revision": meeting.revision + 1, "updated_at": self.clock(),
        })
        try:
            if not self.meetings.replace(updated, meeting.revision):
                raise DraftConflict("회의 자료가 바뀌었어요. 최신 자료를 다시 열어 주세요.")
        except MeetingSourceChanged as exc:
            raise DraftConflict(SOURCE_CHANGED) from exc
        return updated
