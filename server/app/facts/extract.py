import json
import re
from collections.abc import Mapping

from app.dialogue.machine import AgendaItem
from app.domain.answers import conversation_intent, is_instruction_answer, is_uncertain_answer, is_unclear_count_answer
from app.domain.models import Certainty, ObservationPeriod, Session, Speaker
from app.domain.registry import Registry
from app.facts.checks import ExtractedFact, ExtractionResult
from app.io.llm import LLM


def legacy_questions(registry: Registry, session: Session) -> dict[int, AgendaItem]:
    """Recognize only catalog text and a bounded old acknowledgment prefix."""
    found = {}
    for turn in session.turns:
        if turn.speaker != Speaker.AI:
            continue
        for domain in registry.values():
            mappings = domain.question_items or {domain.questions[0]: domain.question_item}
            for question, item in mappings.items():
                if item and re.fullmatch(r"(?:[^\n?？]{1,80}[.!。！]\s+)?" + re.escape(question), turn.text):
                    found[turn.index] = AgendaItem(domain.id, question, item)
    return found


def asked_again(asked: Mapping[int, AgendaItem], session: Session, index: int) -> bool:
    """The call repeats a question when the reply was about something else. Only the later reply answers it."""
    again = asked.get(index + 2)
    return (again is not None and (again.domain, again.item) == (asked[index].domain, asked[index].item)
            and index + 3 < len(session.turns))


def extract_facts(llm: LLM, registry: Registry, session: Session,
                  system_prompt: str, *, asked_items: Mapping[int, AgendaItem] | None = None,
                  ignored_turn: int | None = None) -> ExtractionResult:
    catalog = [{"domain": domain.id, "label": domain.label,
                "items": [item.model_dump(mode="json") for item in domain.items]}
               for domain in registry.values()]
    transcript = "\n".join(
        f"[{turn.index}] {'어르신' if turn.speaker == Speaker.ELDER else 'AI'}: {turn.text}"
        for turn in session.turns
    )
    asked = dict(asked_items) if asked_items else legacy_questions(registry, session)
    metadata = [{"question_turn": index, "domain": item.domain, "item": item.item,
                 "question": item.question} for index, item in asked.items()]
    user = "항목 목록:\n" + json.dumps(catalog, ensure_ascii=False) + \
        "\n실제로 물어본 항목(답변 사실이 아님):\n" + json.dumps(metadata, ensure_ascii=False) + \
        "\n대화 기록:\n" + transcript
    result = llm.structured(system_prompt, user, ExtractionResult, max_tokens=4000)
    instruction_turns = {turn.index for turn in session.turns
                         if turn.speaker == Speaker.ELDER and is_instruction_answer(turn.text)}
    control_turns = {turn.index for turn in session.turns
                     if turn.speaker == Speaker.ELDER and conversation_intent(turn.text) is not None}
    # "네, 부탁해요" to a welfare tip says nothing about the person's condition.
    if ignored_turn is not None:
        control_turns.add(ignored_turn)
    facts = [fact for fact in result.facts if fact.evidence_turn not in instruction_turns | control_turns]
    # Every actual asked item must remain visible; never infer a value from its question.
    for question, answer in zip(session.turns, session.turns[1:]):
        if (
            question.speaker != Speaker.AI or answer.speaker != Speaker.ELDER
        ):
            continue
        if answer.index in control_turns:
            continue
        item = asked.get(question.index)
        if item is not None and asked_again(asked, session, question.index):
            continue
        if item is None or item.domain not in registry or item.item not in {
            entry.key for entry in registry[item.domain].items
        }:
            continue
        domain = registry[item.domain]
        associated = [fact for fact in facts
                      if fact.domain == domain.id and fact.item == item.item
                      and fact.evidence_turn in (None, answer.index)]
        specification = next(entry for entry in domain.items if entry.key == item.item)
        unclear_count = specification.kind == "count" and "몇" in item.question and is_unclear_count_answer(answer.text)
        if associated and not (is_uncertain_answer(answer.text) or unclear_count
                               or answer.index in instruction_turns):
            continue
        facts = [
            fact for fact in facts
            if not (fact.domain == domain.id and fact.item == item.item
                    and fact.evidence_turn in (None, answer.index))
        ]
        facts.append(ExtractedFact(
            domain=domain.id, item=item.item, value=None, certainty=Certainty.UNCONFIRMED,
            period=item.period or (ObservationPeriod.TODAY if "오늘" in item.question else ObservationPeriod.SINCE_LAST),
            evidence_turn=answer.index, evidence_quote=answer.text,
        ))
    return ExtractionResult(facts=facts)
