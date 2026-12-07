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


_FILLER = (
    "아이고|어이구|에이|어|음|아|뭐|좀|한번|꼭|그럼|그러면|그거|그건|그것도|그것좀|저는|나는|난|지금은|"
    "선생님|선생님께|선생님한테|고맙지만|고마운데|고마워요|고맙습니다|감사해요|감사합니다"
)
_PLEASE = "(?:줘요?|주세요|주십시오|주시?면(?:좋겠|고맙겠|감사하겠)(?:어요|네요|습니다))"
_ACCEPT = (
    "네|예|응|그럼요|그래요?|그러세요|그러죠|그럽시다|그렇게해요|좋(?:아요?|지요?|죠|습니다|겠어요|겠네요)|"
    "부탁(?:해요?|합니다|할게요|드려요|드립니다|드릴게요)|"
    f"(?:그렇게)?(?:남겨|알아봐|물어봐|전해|신청해|해){_PLEASE}|"
    "(?:받고|받아보고|해보고|신청하고)싶(?:어요?|네요|습니다)|(?:받아볼게요|해볼게요|신청할게요)"
)
_DECLINE = (
    "아니|아니요|아니오|아뇨|아니에요|아닙니다|괜찮(?:아요?|습니다)|됐(?:어요?|습니다)|싫(?:어요?|습니다)|"
    "(?:그런거)?필요(?:는|도)?없(?:어요?|네요|습니다)|안(?:할래요?|받을래요?|해도돼요|남겨도돼요|알아봐줘도돼요)|"
    "(?:남기지|하지)(?:마요|마세요)|(?:다음에|나중에)(?:요|할게요|해요)?|"
    "(?:이미|벌써)(?:받고있어요?|하고있어요?|받아요|받았어요?|했어요?|신청했어요?)"
)


def offer_answer(text: str) -> Literal["yes", "no", "unclear"]:
    """Read a reply to an offer of help. Only a whole yes or no counts. Staff read everything else."""
    if re.search("[?？]", text):
        return "unclear"
    words = re.sub(r"\W+", "", text)
    for answer, phrases in (("yes", _ACCEPT), ("no", _DECLINE)):
        if re.fullmatch(f"(?:{_FILLER})*(?:{phrases})(?:{phrases}|{_FILLER})*", words):
            return answer
    return "unclear"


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
