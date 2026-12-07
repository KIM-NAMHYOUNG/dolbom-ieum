"""Read the original question/answer pairs even when structured extraction was skipped."""

import re
from collections.abc import Iterator

from app.dialogue.machine import AgendaItem
from app.domain.answers import conversation_intent, is_instruction_answer, is_uncertain_answer
from app.domain.models import Speaker, Turn
from app.domain.registry import Registry
from app.facts.extract import asked_again, legacy_questions
from app.store import SessionRecord


_REFUSAL = re.compile(
    r"(?:(?:그건|그건요|오늘은)\s*)?(?:(?:답변|대답|말)(?:을|씀)?\s*"
    r"(?:안\s*할래요?|하기\s*싫(?:어(?:요)?)?)|넘어가(?:요|세요)|패스)[.?!\s]*"
)
_OPEN_QUESTION = re.compile(r"몇|얼마|어떠|어떻|어때|어땠|무엇|뭘")
_YES_NO = re.compile(r"(?:네|예|응|그래(?:요)?|아니(?:요|에요)?)[.!?。！\s]*")


def answer_summary(answer: Turn | None, question: str) -> str | None:
    """Retain a partial response verbatim; never assign a clinical value from the question."""
    if answer is None or answer.speaker != Speaker.ELDER:
        return None
    text = answer.text.strip()
    substantive = re.sub(r"^(?:(?:음+|어+|흠+|아+|네|예|응)[\s.,!?…]+)+", "", text).strip()
    if (not text or conversation_intent(text) or is_instruction_answer(text) or is_uncertain_answer(substantive)
            or re.fullmatch(r"[음어흠아\W]+", text) or _REFUSAL.fullmatch(substantive)):
        return None
    if _OPEN_QUESTION.search(question) and _YES_NO.fullmatch(substantive or text):
        return None
    return text


def question_responses(record: SessionRecord, registry: Registry) -> Iterator[tuple[AgendaItem, Turn, Turn | None, str | None]]:
    turns = {turn.index: turn for turn in record.session.turns}
    asked = record.asked_items or legacy_questions(registry, record.session)
    for index, entry in sorted(asked.items()):
        question = turns.get(index)
        if question is None or question.speaker != Speaker.AI:
            continue
        answer = None if asked_again(asked, record.session, index) else turns.get(index + 1)
        if (answer is None or answer.speaker != Speaker.ELDER or conversation_intent(answer.text)
                or is_instruction_answer(answer.text)):
            answer = None
        yield entry, question, answer, answer_summary(answer, entry.question)
