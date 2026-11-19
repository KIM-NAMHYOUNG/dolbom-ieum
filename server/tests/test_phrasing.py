from pathlib import Path

import pytest

from app.dialogue.machine import Say, SayKind
from app.dialogue.phrasing import LLMPhraser, PhrasedText, TemplatePhraser
from app.domain.models import Speaker, Turn
from app.io.llm import ChatMessage, LLM, ScriptedProvider
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard

DATA = Path(__file__).resolve().parents[2] / "data" / "safety"
LEXICON = Lexicon.load(DATA / "lexicon.yaml")
TEMPLATE = TemplatePhraser(LEXICON)
GUARD = OutputGuard.load(DATA / "output_guard.yaml")
TURNS = [Turn(index=i, speaker=Speaker.ELDER if i % 2 else Speaker.AI, text=f"말{i}") for i in range(8)]
QUESTION = Say(SayKind.QUESTION, question="오늘 약은 드셨어요?")


@pytest.mark.parametrize("say, expected", [
    (Say(SayKind.GREETING), "어르신, 안녕하세요. 돌봄이음이에요. 잠깐 안부 여쭤봐도 될까요?"),
    (QUESTION, "오늘 약은 드셨어요?"),
    (Say(SayKind.QUESTION, question="식사는요?", after_confirm=True), "다행이에요. 식사는요?"),
    (Say(SayKind.CLOSING), "오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?"),
    (Say(SayKind.CLOSING, after_confirm=True), "다행이에요. 오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?"),
    (Say(SayKind.GOODBYE), "이야기 나눠 주셔서 고마워요. 다음에 또 안부 여쭐게요. 편안한 하루 보내세요."),
    (Say(SayKind.GOODBYE, after_confirm=True), "다행이에요. 이야기 나눠 주셔서 고마워요. 다음에 또 안부 여쭐게요. 편안한 하루 보내세요."),
    (Say(SayKind.REPROMPT, repeat=SayKind.GREETING), "제 말 잘 들리세요? 어르신, 안녕하세요. 돌봄이음이에요. 잠깐 안부 여쭤봐도 될까요?"),
    (Say(SayKind.REPROMPT, repeat=SayKind.QUESTION, question="식사는요?"), "제 말 잘 들리세요? 식사는요?"),
    (Say(SayKind.REPROMPT, repeat=SayKind.CLOSING), "제 말 잘 들리세요? 오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?"),
    (Say(SayKind.NO_ANSWER_GOODBYE), "대답이 없으셔서 오늘은 여기서 마칠게요. 다음에 다시 안부 여쭐게요."),
])
def test_templates(say, expected):
    assert TEMPLATE.phrase(say, []) == PhrasedText(expected, "template")


@pytest.mark.parametrize("say, expected", [
    (Say(SayKind.EMERGENCY_CONFIRM, category="physical"),
     "제가 잘 들었는지 여쭤볼게요. 지금 숨쉬기 힘들거나, 쓰러질 만큼 몸이 많이 안 좋으세요?"),
    (Say(SayKind.EMERGENCY_GUIDANCE, category="physical"),
     "지금 많이 위험하실 수 있어요. 바로 119에 전화하세요. 전화가 어려우시면 큰 소리로 주변에 도움을 청하세요. 이 내용은 담당 선생님 화면에도 남겨 둘게요."),
])
def test_emergency_is_fixed_and_never_sent_to_llm(say, expected):
    provider = ScriptedProvider(["금지된 대체 문장"])
    phraser = LLMPhraser(LLM(provider), GUARD, TEMPLATE, "규칙")
    assert phraser.phrase(say, TURNS) == PhrasedText(expected, "fixed")
    assert provider.requests == []


def test_llm_gets_last_six_turns_and_exact_question():
    provider = ScriptedProvider(["그러셨군요. 오늘 약은 드셨어요?"])
    phraser = LLMPhraser(LLM(provider), GUARD, TEMPLATE, "규칙")
    assert phraser.phrase(QUESTION, TURNS) == PhrasedText("그러셨군요. 오늘 약은 드셨어요?", "llm")
    request = provider.requests[0]
    assert request.system == "규칙"
    assert request.messages == (
        ChatMessage("user", '{"elder_statement": "말7", "recent_dialogue": [{"speaker": "ai", "text": "말2"}, '
                            '{"speaker": "elder", "text": "말3"}, {"speaker": "ai", "text": "말4"}, '
                            '{"speaker": "elder", "text": "말5"}, {"speaker": "ai", "text": "말6"}, '
                            '{"speaker": "elder", "text": "말7"}], "current_question": "오늘 약은 드셨어요?"}'),
    )


@pytest.mark.parametrize("responses, reason", [
    ([], "llm_error"), (["   "], "empty"), (["가" * 151], "too_long"),
    (["안녕하세요\n약은요?"], "multiline"), (["약은 2알 드세요"], "guard:dosage"),
    (["약을 끊어 보세요"], "guard:medication_change"), (["치매일 수 있어요"], "guard:diagnosis"),
])
def test_llm_rejection_uses_template(responses, reason):
    phraser = LLMPhraser(LLM(ScriptedProvider(responses)), GUARD, TEMPLATE, "규칙")
    assert phraser.phrase(QUESTION, TURNS) == PhrasedText("오늘 약은 드셨어요?", f"fallback:{reason}")


def test_llm_acknowledgment_length_boundary():
    accepted = "가" * 58 + "어요"
    phraser = LLMPhraser(LLM(ScriptedProvider([accepted])), GUARD, TEMPLATE, "규칙")
    assert phraser.phrase(QUESTION, TURNS) == PhrasedText(f"{accepted} 오늘 약은 드셨어요?", "llm")
    rejected = "가" * 59 + "어요"
    phraser = LLMPhraser(LLM(ScriptedProvider([rejected])), GUARD, TEMPLATE, "규칙")
    assert phraser.phrase(QUESTION, TURNS) == PhrasedText("오늘 약은 드셨어요?", "fallback:acknowledgment")


@pytest.mark.parametrize("say, turns, expected", [
    (QUESTION, [], "오늘 약은 드셨어요?"),
    (QUESTION, [Turn(index=0, speaker=Speaker.AI, text="인사")], "오늘 약은 드셨어요?"),
    (Say(SayKind.QUESTION, question="식사는요?", after_confirm=True), TURNS, "다행이에요. 식사는요?"),
    (Say(SayKind.CLOSING), TURNS, "오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?"),
])
def test_template_only_paths_do_not_consume_llm(say, turns, expected):
    provider = ScriptedProvider(["예상 밖"])
    phraser = LLMPhraser(LLM(provider), GUARD, TEMPLATE, "규칙")
    assert phraser.phrase(say, turns) == PhrasedText(expected, "template")
    assert provider.requests == []
