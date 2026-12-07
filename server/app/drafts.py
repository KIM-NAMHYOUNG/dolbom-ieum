from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime
import hashlib
import json

from app.domain.drafting import build_draft_content, draft_field, observation_date
from app.domain.models import Certainty, DraftEvidence, DraftSentence, DraftStatus, ObservationPeriod, RecordDraft
from app.domain.registry import Registry
from app.draft_store import DraftStore
from app.facts.interview_answers import question_responses
from app.store import SessionRecord, Store


class DraftNotFound(Exception):
    pass


class InvalidDraftRequest(Exception):
    pass


class DraftConflict(Exception):
    pass


class DraftService:
    def __init__(self, store: Store, drafts: DraftStore, registry: Registry,
                 clock: Callable[[], datetime], new_id: Callable[[], str]):
        self.store = store
        self.drafts = drafts
        self.registry = registry
        self.clock = clock
        self.new_id = new_id

    def _require_client(self, client_id: str) -> None:
        if client_id not in self.store.plans:
            raise DraftNotFound("대상자를 찾을 수 없어요.")

    def list(self, client_id: str) -> list[RecordDraft]:
        self._require_client(client_id)
        return self.drafts.for_client(client_id)

    def get(self, draft_id: str) -> RecordDraft:
        draft = self.drafts.get(draft_id)
        if draft is None:
            raise DraftNotFound("기록을 찾을 수 없어요.")
        return draft

    def get_revision(self, draft_id: str, revision: int | None) -> RecordDraft:
        draft = self.get(draft_id)
        if revision is not None and draft.revision != revision:
            raise DraftConflict("기록이 바뀌었어요. 최신 기록을 다시 열어 주세요.")
        return draft

    def create(self, client_id: str, start: date, end: date) -> RecordDraft:
        self._require_client(client_id)
        if start > end:
            raise InvalidDraftRequest("종료일은 시작일과 같거나 이후여야 해요.")
        existing = self.drafts.for_period(client_id, start, end)
        if existing is not None:
            return existing
        with self.store.lock:
            fingerprint, visits, responses, _, _ = self._source_locked(client_id, start, end)
        return self.drafts.create(self._compose(client_id, start, end, fingerprint, visits, responses))

    def _reported_answers(self, record: SessionRecord) -> list[DraftSentence]:
        visit = record.session
        sentences = []
        reviewed = {review.fact_index for review in record.fact_reviews}
        superseded = {(review.original.domain, review.original.item, review.original.evidence_turn)
                      for review in record.fact_reviews}
        for entry, question, answer, text in question_responses(record, self.registry):
            if answer is None or text is None or entry.period == ObservationPeriod.EARLIER:
                continue
            domain = self.registry[entry.domain]
            item = entry.item or domain.question_items.get(entry.question)
            if item is None or not any(spec.key == item for spec in domain.items):
                continue
            if (entry.domain, item, answer.index) in superseded:
                continue
            related = [(index, fact) for index, fact in enumerate(record.facts)
                       if fact.domain == entry.domain and fact.item == item and fact.evidence_turn in (None, answer.index)]
            if any(index in reviewed or fact.certainty != Certainty.UNCONFIRMED or fact.period == ObservationPeriod.EARLIER
                   for index, fact in related):
                continue
            if record.rejected_facts and not related:
                # Older sessions retain a rejection count, but cannot identify which omitted item was rejected.
                continue
            source = DraftEvidence(session_id=visit.id, turn_index=answer.index, quote=text, turn_text=answer.text,
                                   observed_on=observation_date(answer.at or visit.ended_at))
            sentences.append(DraftSentence(id=f"turn:{visit.id}:{question.index}:{entry.domain}:{item}",
                                           field=draft_field(entry.domain, item), text=f"{entry.question}\n“{text}”",
                                           fact_refs=[source]))
        return sentences

    def _source_locked(self, client_id: str, start: date, end: date):
        visits = []
        sources = []
        responses = {}
        pending, failed = [], []
        for record in self.store.sessions.values():
            visit = record.session
            if visit.client_id != client_id or visit.ended_at is None:
                continue
            if start <= observation_date(visit.ended_at) <= end:
                alerts = [self.store.alerts[alert_id] for alert_id in record.alert_ids]
                source = {
                    # AI calls leave the key out, so drafts made before interviews existed keep their fingerprint.
                    "session": visit.model_dump(mode="json", exclude=None if visit.interviewer else {"interviewer"}),
                    "extraction": record.extraction,
                    "facts": [fact.model_dump(mode="json") for fact in record.facts],
                    "alerts": [alert.model_dump(mode="json", exclude={"status"}) for alert in alerts],
                }
                sources.append(source)
                if record.extraction == "done" or (record.extraction == "skipped" and not record.facts):
                    reported = self._reported_answers(record)
                    if reported:
                        responses[visit.id] = reported
                        source["reported_answers"] = [row.model_dump(mode="json") for row in reported]
                    if reported or record.extraction == "done":
                        visits.append((visit, list(record.facts), alerts))
                elif record.extraction == "pending":
                    pending.append(visit.id)
                elif record.extraction == "failed":
                    failed.append(visit.id)
        sources.sort(key=lambda source: source["session"]["id"])
        fingerprint = hashlib.sha256(json.dumps(
            {"form_version": 2, "visits": sources}, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        ).encode("utf-8")).hexdigest()
        visits.sort(key=lambda visit: (visit[0].ended_at, visit[0].id))
        return fingerprint, visits, responses, pending, failed

    def _compose(self, client_id, start, end, fingerprint, visits, responses) -> RecordDraft:
        if not responses and not any(facts for _, facts, _ in visits):
            raise InvalidDraftRequest("이 기간에 기록할 수 있는 안부 답변이 없어요. 기간을 다시 선택해 주세요.")
        content = build_draft_content(self.registry, visits, responses)
        now = self.clock()
        return RecordDraft(
            id=self.new_id(), client_id=client_id, period_start=start, period_end=end,
            sentences=content.sentences, inferences=content.inferences, followups=content.followups,
            created_at=now, updated_at=now, source_fingerprint=fingerprint,
            source_session_ids=[visit.id for visit, _, _ in visits],
        )

    def source_status(self, draft_id: str) -> dict:
        draft = self.get(draft_id)
        self._require_client(draft.client_id)
        with self.store.lock:
            fingerprint, visits, _, pending, failed = self._source_locked(
                draft.client_id, draft.period_start, draft.period_end,
            )
        return {
            "record_id": draft.id, "revision": draft.revision,
            "is_current": draft.source_fingerprint == fingerprint,
            "ready_sessions": len(visits), "pending_session_ids": pending,
            "failed_session_ids": failed, "source_session_ids": draft.source_session_ids,
        }

    def refresh(self, draft_id: str, revision: int) -> RecordDraft:
        source = self.get_revision(draft_id, revision)
        self._require_client(source.client_id)
        with self.store.lock:
            fingerprint, visits, responses, pending, failed = self._source_locked(
                source.client_id, source.period_start, source.period_end,
            )
            if pending or failed:
                raise DraftConflict("선택한 기간에 정리가 끝나지 않은 안부가 있어요. 먼저 안부를 정리해 주세요.")
            candidate = self._compose(source.client_id, source.period_start, source.period_end, fingerprint, visits, responses)
            updated = self.drafts.fork(source, candidate)
        if updated is None:
            raise DraftConflict("기록이 바뀌었어요. 같은 기간의 최신 기록을 다시 열어 주세요.")
        return updated

    def _require_revision(self, draft: RecordDraft, revision: int) -> None:
        if draft.status == DraftStatus.APPROVED:
            raise DraftConflict("승인한 기록은 수정할 수 없어요.")
        if draft.revision != revision:
            raise DraftConflict("다른 수정이 저장됐어요. 최신 기록을 다시 열어 주세요.")

    def _save(self, draft: RecordDraft, **changes) -> RecordDraft:
        updated = draft.model_copy(update={
            **changes, "revision": draft.revision + 1, "updated_at": self.clock(),
        })
        if not self.drafts.replace(updated, draft.revision):
            raise DraftConflict("기록이 바뀌었어요. 최신 기록을 다시 열어 주세요.")
        return updated

    def edit(self, draft_id: str, revision: int, edits: dict[str, str]) -> RecordDraft:
        draft = self.get(draft_id)
        self._require_revision(draft, revision)
        if edits.keys() - {sentence.id for sentence in draft.sentences}:
            raise InvalidDraftRequest("기록에서 찾을 수 없는 문장이 있어요.")
        sentences = [
            sentence.model_copy(update={"text": edits[sentence.id], "edited": True})
            if sentence.id in edits and edits[sentence.id] != sentence.text else sentence
            for sentence in draft.sentences
        ]
        return self._save(draft, sentences=sentences) if sentences != draft.sentences else draft

    def approve(self, draft_id: str, revision: int) -> RecordDraft:
        draft = self.get(draft_id)
        if draft.status == DraftStatus.APPROVED and revision in (draft.revision - 1, draft.revision):
            return draft
        self._require_revision(draft, revision)
        with self.store.lock:
            fingerprint, _, _, pending, failed = self._source_locked(
                draft.client_id, draft.period_start, draft.period_end,
            )
            if pending or failed:
                raise DraftConflict("선택한 기간에 정리가 끝나지 않은 안부가 있어요. 먼저 안부를 정리해 주세요.")
            if draft.source_fingerprint is None or draft.source_fingerprint != fingerprint:
                raise DraftConflict("초안 작성 후 안부 내용이 바뀌었어요. 최신 안부로 새 초안을 만들어 확인해 주세요.")
            return self._save(draft, status=DraftStatus.APPROVED, approved_at=self.clock())
