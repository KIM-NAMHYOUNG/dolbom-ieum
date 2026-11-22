from datetime import date
from html import escape

from app.domain.changes import KOREA_TIME
from app.domain.models import DraftField, DraftNote, DraftSentence, DraftStatus, MeetingDraft, RecordDraft
from app.domain.registry import Registry


FIELD_LABELS = {
    DraftField.SERVICE_USE: "서비스 이용 현황",
    DraftField.SATISFACTION: "만족도",
    DraftField.CONDITION_CHANGE: "상태 변화",
    DraftField.PLAN_REVIEW: "계획 변경 필요 여부",
    DraftField.OVERALL_OPINION: "종합의견 · 담당자 작성",
}


def _section(heading: str, content: str) -> str:
    return f"<section><h2>{escape(heading)}</h2>{content}</section>"


def _statement(statement: DraftSentence | DraftNote) -> str:
    text = statement.text
    if (isinstance(statement, DraftSentence) and statement.id == f"empty:{statement.field}"
        and not statement.edited and not statement.fact_refs):
        text = "미기록"
    body = f'<p class="statement">{escape(text)}</p>'
    if isinstance(statement, DraftSentence) and statement.edited:
        body += "<p>담당자 수정 문장</p>"
    if statement.fact_refs:
        evidence = "".join(
            f"<li>{source.observed_on} · 대화 {source.turn_index}번"
            f"<blockquote>{escape(source.quote)}</blockquote></li>"
            for source in statement.fact_refs
        )
        body += f"<p>근거 발화</p><ul>{evidence}</ul>"
    return body


def _document(title: str, status: str, client_id: str, start: date, end: date, revision: int,
              mock: bool, body: str) -> str:
    mark = "<p><strong>모의 데이터 · 내부 시연용</strong></p>" if mock else ""
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>{escape(title)} ({escape(status)})</title>
<style>
body {{ font-family: system-ui, "Malgun Gothic", sans-serif; color: #202923; line-height: 1.55;
  max-width: 52rem; margin: 2rem auto; padding: 0 1rem; }}
h1 {{ font-size: 1.65rem; }} h2 {{ font-size: 1.12rem; }}
header, section {{ border-bottom: 1px solid #adb6ad; padding-bottom: .75rem; }}
.statement, blockquote {{ white-space: pre-wrap; overflow-wrap: anywhere; }}
blockquote {{ margin: .15rem 0 .65rem; padding-left: .65rem; border-left: 2px solid #adb6ad; }}
@media print {{ body {{ margin: 0; padding: 0; }} h2 {{ break-after: avoid; }} li {{ break-inside: avoid; }} }}
</style>
</head>
<body><header><h1>{escape(title)} · {escape(status)}</h1>
<p>대상자 {escape(client_id)} · 안부 기간 {start} ~ {end} · 수정 번호 {revision}</p>{mark}</header>
{body}
</body></html>"""


def _contains_mock(statements: list[DraftSentence | DraftNote]) -> bool:
    return any(ref.session_id.startswith("demo-") for statement in statements for ref in statement.fact_refs)


def render_record(draft: RecordDraft, registry: Registry) -> str:
    status = "초안" if draft.status == DraftStatus.DRAFT else "승인 완료"
    approval = ""
    if draft.approved_at is not None:
        approved = draft.approved_at.astimezone(KOREA_TIME).strftime("%Y-%m-%d %H:%M")
        approval = f"<p>승인 시각 {approved} (한국 시간)</p>"
    approval += f"<p>기록 버전 {draft.generation}</p>"
    if draft.source_record_id:
        approval += "<p>이전 기록을 보존하고 최신 안부를 반영해 새로 작성한 기록입니다.</p>"
    sections = [
        _section(label, "".join(_statement(sentence) for sentence in draft.sentences if sentence.field == field)
                 or "<p>미기록</p>")
        for field, label in FIELD_LABELS.items()
    ]
    if draft.inferences:
        sections.append(_section("추정 내용", "".join(_statement(note) for note in draft.inferences)))
    if draft.followups:
        questions = "".join(
            f"<li>{escape(registry[entry.domain].label)} · {escape(entry.question)}</li>" for entry in draft.followups
        )
        sections.append(_section("다음 안부에서 확인할 질문", f"<ul>{questions}</ul>"))
    return _document("모니터링 기록", status, draft.client_id, draft.period_start, draft.period_end, draft.revision,
                     _contains_mock([*draft.sentences, *draft.inferences]), approval + "".join(sections))


def render_meeting(meeting: MeetingDraft) -> str:
    reasons = _section("원본 모니터링 기록에서 선택한 변화와 근거", "".join(_statement(reason) for reason in meeting.reasons))
    options = "".join(f"<li>{escape(option)}</li>" for option in meeting.service_review_options)
    author = "담당자 편집 문장" if meeting.service_options_edited else "시스템이 제안한 검토 문장"
    review = _section("검토할 서비스 변경", f"<p>{author}</p><ul>{options}</ul><p>변경 여부는 담당자가 판단합니다.</p>")
    original = ""
    if meeting.service_options_edited:
        initial = "".join(f"<li>{escape(option)}</li>" for option in meeting.original_service_review_options)
        original = _section("처음 제안된 검토 문장", f"<ul>{initial}</ul>")
    notes = _section("담당자 검토 의견", f'<p class="statement">{escape(meeting.staff_notes) or "아직 적지 않았습니다."}</p>'
                     "<p>담당자가 작성한 의견이며, 대화에서 추출한 사실과 구분합니다.</p>")
    updated = meeting.updated_at.astimezone(KOREA_TIME).strftime("%Y-%m-%d %H:%M")
    note = ("<p>담당자가 계획 변경 검토가 필요하다고 선택했습니다. 서비스 변경을 확정한 자료가 아닙니다.</p>"
            f"<p>회의 자료 버전 {meeting.revision} · 저장 시각 {updated} (한국 시간)</p>")
    return _document("통합지원회의 상정 자료", "초안", meeting.client_id, meeting.period_start, meeting.period_end,
                     meeting.source_revision, _contains_mock([*meeting.reasons]), note + reasons + notes + review + original)
