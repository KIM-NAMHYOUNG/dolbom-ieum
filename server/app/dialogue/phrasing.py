from dataclasses import dataclass

from app.dialogue.machine import Say, SayKind
from app.domain.models import Speaker, Turn
from app.io.llm import ChatMessage, LLM, LLMError
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard


@dataclass(frozen=True)
class PhrasedText:
    text: str
    source: str


def question_messages(turns: list[Turn], question: str) -> tuple[ChatMessage, ...]:
    # Open-model chat templates reject histories that start with the assistant or repeat a role,
    # so the recent conversation travels as text inside one user message.
    recent = "\n".join(f"{'어르신' if t.speaker == Speaker.ELDER else 'AI'}: {t.text}" for t in turns[-6:])
    last = next(t.text for t in reversed(turns) if t.speaker == Speaker.ELDER)
    return (ChatMessage("user", f"최근 대화:\n{recent}\n\n어르신이 방금 하신 말: {last}\n"
                                f"이번에 여쭤볼 질문: {question}\n"
                                "짧게 공감한 뒤 이 질문 하나만 해 주세요."),)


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
    def __init__(self, llm: LLM, guard: OutputGuard, template: TemplatePhraser, system_prompt: str):
        self.llm = llm
        self.guard = guard
        self.template = template
        self.system_prompt = system_prompt

    def phrase(self, say: Say, turns: list[Turn]) -> PhrasedText:
        if say.kind != SayKind.QUESTION or say.after_confirm or not any(
            turn.speaker == Speaker.ELDER for turn in turns
        ):
            return self.template.phrase(say, turns)
        try:
            text = self.llm.chat(self.system_prompt, question_messages(turns, say.question))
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
                return PhrasedText(text, "llm")
        return PhrasedText(self.template.phrase(say, turns).text, f"fallback:{reason}")
