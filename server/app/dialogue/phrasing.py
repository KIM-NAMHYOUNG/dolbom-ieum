from dataclasses import dataclass
import json
import re

from app.dialogue.machine import Heard, Reading, Say, SayKind
from app.domain.answers import UNCERTAIN_STATEMENT, is_instruction_answer
from app.domain.models import Session, Speaker, Turn
from app.domain.registry import Registry
from app.dialogue.natural_fastpath import fast_acknowledgment
from app.io.llm import ChatMessage, LLM, LLMError
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard


PERMISSION = "잠깐 안부 여쭤봐도 될까요?"
ASKS_NOTE = "그건 제가 답해 드리기 어려워요. 물어보신 말씀은 담당 선생님 화면에 남겨 둘게요."
INTRODUCTION = "저는 안부를 여쭙는 인공지능 돌봄이음이에요. 돈이나 비밀번호는 여쭤보지 않아요."
AGAIN = "한 번만 더 여쭐게요."
UNCLEAR = f"제가 잘 이해할 수 있게 {AGAIN}"
REPEATING = "다시 말씀드릴게요."
CAN_YOU_HEAR = "제 말 잘 들리세요?"
RELIEF = "다행이에요."
SPOKEN_LEADS = frozenset((ASKS_NOTE, INTRODUCTION, AGAIN, UNCLEAR, REPEATING, CAN_YOU_HEAR, RELIEF, PERMISSION))
_LEADS = {Heard.ASKS: ASKS_NOTE, Heard.WHO: INTRODUCTION}
_ACKNOWLEDGMENT_LIMIT = 60
_QUESTION_ENDING = re.compile(r"(?:나요|까요|니|까|냐|는지|세요)[.!。！\s]*$")
_DECLARATIVE_ENDING = re.compile(r"(?:군요|네요|어요|아요|해요|예요|이에요|입니다|합니다)[.!。！\s]*$")


@dataclass(frozen=True)
class PhrasedText:
    text: str
    source: str


def speakable_acknowledgment(text: str) -> bool:
    """One short statement. Questions, instructions and second sentences are not spoken."""
    return bool(
        text and len(text) <= _ACKNOWLEDGMENT_LIMIT
        and not any(marker in text for marker in ("?", "？", "\n"))
        and not re.search(r"[.!。！].*\S", text)
        and not _QUESTION_ENDING.search(text)
        and _DECLARATIVE_ENDING.search(text)
    )


def already_said(text: str, turns: list[Turn]) -> bool:
    return any(turn.speaker == Speaker.AI and turn.text.startswith(text + " ") for turn in turns[-6:])


def elder_questions(session: Session) -> list[Turn]:
    """Read back from the conversation what the person asked and the call could not answer."""
    return [turn for turn, response in zip(session.turns, session.turns[1:])
            if turn.speaker == Speaker.ELDER and response.speaker == Speaker.AI
            and response.text.startswith(ASKS_NOTE)]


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
            return PhrasedText(f"{CAN_YOU_HEAR} {repeated.text}", "template")
        heard, echo = say.reading.heard, say.reading.echo
        if echo and already_said(echo, turns):
            echo = ""
        source = "echo" if echo else "template"
        if kind == SayKind.CLARIFY:
            lead = _LEADS.get(heard) or (
                REPEATING if heard == Heard.REPEAT else f"{echo} {AGAIN}" if echo else UNCLEAR)
            return PhrasedText(f"{lead} {say.question or PERMISSION}", source)
        if kind == SayKind.REPEAT:
            repeated = self.phrase(Say(say.repeat, domain=say.domain, question=say.question), turns)
            return PhrasedText(f"{REPEATING} {repeated.text}", "template")
        if kind == SayKind.WAIT:
            return PhrasedText("네, 천천히 생각하고 말씀해 주세요.", "template")
        text = {
            SayKind.GREETING: f"어르신, 안녕하세요. 돌봄이음이에요. {PERMISSION}",
            SayKind.QUESTION: say.question,
            SayKind.CLOSING: "오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?",
            SayKind.GOODBYE: "이야기 나눠 주셔서 고마워요. 다음에 또 안부 여쭐게요. 편안한 하루 보내세요.",
            SayKind.NO_ANSWER_GOODBYE: "대답이 없으셔서 오늘은 여기서 마칠게요. 다음에 다시 안부 여쭐게요.",
        }[kind]
        if say.after_confirm and kind in (SayKind.QUESTION, SayKind.CLOSING, SayKind.GOODBYE):
            text = f"{RELIEF} {text}"
        lead = _LEADS.get(heard, echo)
        return PhrasedText(f"{lead} {text}" if lead else text, source)


class LLMPhraser:
    def __init__(self, llm: LLM, guard: OutputGuard, template: TemplatePhraser, system_prompt: str,
                 registry: Registry | None = None):
        self.llm = llm
        self.guard = guard
        self.template = template
        self.system_prompt = system_prompt
        self.registry = registry

    def phrase(self, say: Say, turns: list[Turn]) -> PhrasedText:
        if say.kind != SayKind.QUESTION or say.after_confirm or say.reading != Reading() or not any(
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
                if not speakable_acknowledgment(acknowledgment):
                    reason = "acknowledgment"
                else:
                    if already_said(acknowledgment, turns):
                        return PhrasedText(say.question, "fallback:repeated_acknowledgment")
                    return PhrasedText(f"{acknowledgment} {say.question}", "llm")
        return PhrasedText(self.template.phrase(say, turns).text, f"fallback:{reason}")
