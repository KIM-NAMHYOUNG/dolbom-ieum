from dataclasses import dataclass
import json
import re

from app.dialogue.machine import Say, SayKind
from app.domain.answers import UNCERTAIN_STATEMENT, is_instruction_answer
from app.domain.models import Speaker, Turn
from app.domain.registry import Registry
from app.dialogue.natural_fastpath import fast_acknowledgment
from app.io.llm import ChatMessage, LLM, LLMError
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard


_ACKNOWLEDGMENT_LIMIT = 60
_QUESTION_ENDING = re.compile(r"(?:나요|까요|니|까|냐|는지|세요)[.!。！\s]*$")
_DECLARATIVE_ENDING = re.compile(r"(?:군요|네요|어요|아요|해요|예요|이에요|입니다|합니다)[.!。！\s]*$")


@dataclass(frozen=True)
class PhrasedText:
    text: str
    source: str


def acknowledgment_messages(turns: list[Turn], say: Say | None = None) -> tuple[ChatMessage, ...]:
    last = next(t.text for t in reversed(turns) if t.speaker == Speaker.ELDER)
    context = [{"speaker": turn.speaker, "text": turn.text[:300]} for turn in turns[-6:]]
    payload = {"elder_statement": last, "recent_dialogue": context,
               "current_question": say.question if say is not None else None}
    return (ChatMessage("user", json.dumps(payload, ensure_ascii=False)),)


class TemplatePhraser:
    def __init__(self, lexicon: Lexicon):
        self.lexicon = lexicon

    def phrase(self, say: Say, turns: list[Turn]) -> PhrasedText:
        kind = say.kind
        if kind in (SayKind.EMERGENCY_CONFIRM, SayKind.EMERGENCY_GUIDANCE):
            category = self.lexicon.category(say.category)
            return PhrasedText(category.confirm if kind == SayKind.EMERGENCY_CONFIRM
                               else category.guidance, "fixed")
        if kind == SayKind.REPROMPT:
            repeated = self.phrase(Say(say.repeat, domain=say.domain, question=say.question), turns)
            return PhrasedText("제 말 잘 들리세요? " + repeated.text, "template")
        if kind == SayKind.CLARIFY:
            return PhrasedText("제가 잘 이해할 수 있게 한 번만 더 여쭐게요. " + say.question, "template")
        if kind == SayKind.REPEAT:
            repeated = self.phrase(Say(say.repeat, domain=say.domain, question=say.question), turns)
            return PhrasedText("다시 말씀드릴게요. " + repeated.text, "template")
        if kind == SayKind.WAIT:
            return PhrasedText("네, 천천히 생각하고 말씀해 주세요.", "template")
        text = {
            SayKind.GREETING: "어르신, 안녕하세요. 돌봄이음이에요. 잠깐 안부 여쭤봐도 될까요?",
            SayKind.QUESTION: say.question,
            SayKind.CLOSING: "오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?",
            SayKind.GOODBYE: "이야기 나눠 주셔서 고마워요. 다음에 또 안부 여쭐게요. 편안한 하루 보내세요.",
            SayKind.NO_ANSWER_GOODBYE: "대답이 없으셔서 오늘은 여기서 마칠게요. 다음에 다시 안부 여쭐게요.",
        }[kind]
        if say.after_confirm and kind in (SayKind.QUESTION, SayKind.CLOSING, SayKind.GOODBYE):
            text = "다행이에요. " + text
        return PhrasedText(text, "template")


class LLMPhraser:
    def __init__(self, llm: LLM, guard: OutputGuard, template: TemplatePhraser, system_prompt: str,
                 registry: Registry | None = None):
        self.llm = llm
        self.guard = guard
        self.template = template
        self.system_prompt = system_prompt
        self.registry = registry

    def phrase(self, say: Say, turns: list[Turn]) -> PhrasedText:
        if say.kind != SayKind.QUESTION or say.after_confirm or not any(
            turn.speaker == Speaker.ELDER for turn in turns
        ):
            return self.template.phrase(say, turns)
        last = next(turn.text for turn in reversed(turns) if turn.speaker == Speaker.ELDER)
        if self.registry is not None:
            acknowledgment = fast_acknowledgment(turns, self.registry)
            if acknowledgment is not None and not self.guard.violation(acknowledgment):
                return PhrasedText((acknowledgment + " " if acknowledgment else "") + say.question,
                                   "deterministic:grounded")
        if UNCERTAIN_STATEMENT.search(last) or is_instruction_answer(last):
            return PhrasedText(f"말씀해 주셔서 고마워요. {say.question}", "template")
        try:
            text = self.llm.chat(self.system_prompt, acknowledgment_messages(turns, say), max_tokens=100, temperature=0)
        except LLMError:
            reason = "llm_error"
        else:
            if not text:
                reason = "empty"
            elif len(text) > 150:
                reason = "too_long"
            elif len(text.splitlines()) != 1:
                reason = "multiline"
            elif violation := self.guard.violation(text):
                reason = f"guard:{violation}"
            else:
                # Support replies from older prompts that already include the exact catalog question.
                acknowledgment = text.removesuffix(say.question).strip()
                if (
                    not acknowledgment
                    or len(acknowledgment) > _ACKNOWLEDGMENT_LIMIT
                    or any(marker in acknowledgment for marker in ("?", "？"))
                    or re.search(r"[.!。！].*\S", acknowledgment)
                    or _QUESTION_ENDING.search(acknowledgment)
                    or not _DECLARATIVE_ENDING.search(acknowledgment)
                ):
                    reason = "acknowledgment"
                else:
                    if any(turn.speaker == Speaker.AI and turn.text.startswith(acknowledgment + " ")
                           for turn in turns[-6:]):
                        return PhrasedText(say.question, "fallback:repeated_acknowledgment")
                    return PhrasedText(f"{acknowledgment} {say.question}", "llm")
        return PhrasedText(self.template.phrase(say, turns).text, f"fallback:{reason}")
