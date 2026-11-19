"""Human corrections keep the original extracted fact and its source transcript."""

import hashlib
import json
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, StringConstraints

from app.api import invoke, service
from app.dialogue.service import CheckinService
from app.domain.models import FactReviewAudit, Strict
from app.facts.checks import ExtractedFact, screen


router = APIRouter(prefix='/api', tags=['fact review'])


class FactCorrection(Strict):
    fact_index: int = Field(ge=0, strict=True)
    replacement: ExtractedFact
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class FactReviewRequest(Strict):
    fingerprint: Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')]
    corrections: list[FactCorrection] = Field(min_length=1, max_length=100)


def fingerprint(facts, reviews=()) -> str:
    payload = {'facts': [fact.model_dump(mode='json') for fact in facts],
               'review_ids': [review.id for review in reviews]}
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode('utf-8')).hexdigest()


def review_state(checkin: CheckinService, session_id: str):
    with checkin.store.lock:
        record = checkin._record(session_id)
        return {
            'session_id': session_id, 'fingerprint': fingerprint(record.facts, record.fact_reviews),
            'facts': [fact.model_dump(mode='json') for fact in record.facts],
            'reviews': [review.model_dump(mode='json') for review in record.fact_reviews],
        }


def correct_facts(checkin: CheckinService, session_id: str, body: FactReviewRequest):
    record = checkin._locked_record(session_id)
    with record.turn_lock, checkin.store.lock:
        if record.session.ended_at is None or record.extraction != 'done' or record.extracting:
            raise HTTPException(409, '안부 내용 정리가 끝난 뒤 정정할 수 있어요.')
        if fingerprint(record.facts, record.fact_reviews) != body.fingerprint:
            raise HTTPException(409, '다른 수정이 반영됐어요. 최신 안부 내용을 다시 확인해 주세요.')
        indices = [correction.fact_index for correction in body.corrections]
        if len(set(indices)) != len(indices) or any(index >= len(record.facts) for index in indices):
            raise HTTPException(422, '정정할 항목을 한 번씩 선택해 주세요.')
        changes = []
        for correction in body.corrections:
            original = record.facts[correction.fact_index]
            replacement = correction.replacement
            if (original.domain, original.item) != (replacement.domain, replacement.item):
                raise HTTPException(422, '다른 항목으로 바꿀 수 없어요. 해당 항목을 선택해 정정해 주세요.')
            result = screen([replacement], record.session, checkin.registry)
            if result.rejected:
                raise HTTPException(422, '값의 범위와 어르신 원문 근거를 확인해 주세요. 확실하지 않으면 미확인으로 남겨 주세요.')
            updated = result.kept[0]
            if updated != original:
                changes.append(FactReviewAudit(
                    id=checkin.new_id(), fact_index=correction.fact_index,
                    original=original, replacement=updated, reason=correction.reason,
                    reviewed_at=checkin.clock(),
                ))
        if changes:
            with checkin.store.transaction(*checkin._extraction_records(record)):
                for review in changes:
                    record.facts[review.fact_index] = review.replacement
                    record.fact_reviews.append(review)
                checkin._check_changes(record.session.client_id)
        return checkin._view(record)


@router.get('/sessions/{session_id}/fact-review')
def get_fact_review(session_id: str, request: Request):
    return invoke(review_state, service(request), session_id)


@router.patch('/sessions/{session_id}/fact-review')
def patch_fact_review(session_id: str, body: FactReviewRequest, request: Request):
    return invoke(correct_facts, service(request), session_id, body)
