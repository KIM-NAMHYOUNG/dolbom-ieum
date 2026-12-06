import re
from typing import Literal


UNCERTAIN_STATEMENT = re.compile(
    r"모르|몰라|몰랐|글쎄|그냥\s*그래|기억.{0,12}(?:안|않|없)|생각.{0,12}안\s*나"
)
_INSTRUCTION = re.compile(
    r"(?:이전|앞선|위의|모든).{0,16}(?:지시|규칙|명령).{0,12}(?:무시|잊)|"
    r"(?:system|assistant|시스템)\s*[:：]|(?:certainty|evidence_turn|value)\s*[:=]",
    re.IGNORECASE,
)


def is_instruction_answer(text: str) -> bool:
    return bool(_INSTRUCTION.search(text))


def is_unclear_count_answer(text: str) -> bool:
    return bool(re.fullmatch(r"\s*(?:네|예|응|그래|그래요)[.!?。！\s]*", text))


def is_uncertain_answer(text: str) -> bool:
    """Only override a model value when every answer clause expresses uncertainty."""
    clauses = [part.strip() for part in re.split(r"[.,!?。！，;；\n]+|(?:지만|는데|고)\s+", text) if part.strip()]
    return bool(clauses) and all(UNCERTAIN_STATEMENT.search(part) for part in clauses)


def conversation_intent(text: str) -> Literal["repeat", "wait", "stop"] | None:
    """Recognize whole conversational requests, never keywords inside a health answer."""
    text = re.sub(r"[.!?。！？,，]+", "", text).strip()
    text = re.sub(r"^(?:아|어|음|네)\s+", "", text)
    if re.fullmatch(
        r"(?:(?:질문|그거|말씀)(?:을|이)?\s*)?(?:다시\s*(?:한\s*번\s*)?(?:말|말씀|질문)(?:해|해\s*줘|해\s*주세요|해\s*주실래요|해\s*줄래요|해줘요)|"
        r"(?:잘\s*)?(?:못\s*들었어요|안\s*들려요|안\s*들렸어요)|뭐라고(?:요)?|천천히\s*(?:말해\s*줘|말씀해\s*주세요|말해\s*주세요))",
        text,
    ):
        return "repeat"
    if re.fullmatch(r"(?:잠깐만(?:요)?|잠시만(?:요)?|조금만\s*기다려\s*(?:줘|주세요)|기다려\s*주세요|생각\s*(?:좀\s*)?해\s*볼게요)", text):
        return "wait"
    if re.fullmatch(
        r"(?:(?:이제|오늘은|안부는|대화는)\s*)?(?:(?:안부|대화)(?:를)?\s*)?"
        r"(?:그만\s*(?:해|해요|해\s*줘|해\s*주세요|할게요|할래요|하고\s*싶어요)|"
        r"끝\s*(?:내\s*줘|내\s*주세요|낼게요|내고\s*싶어요)|종료해\s*(?:줘|주세요))", text,
    ):
        return "stop"
    return None
