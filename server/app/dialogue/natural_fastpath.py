"""Immediate, literal acknowledgments for a small closed set of clear answers.

This does not infer facts, replace extraction, or decide emergencies. The caller
must run the existing dialogue safety path and output guard as usual. Anything
outside an exact question context and whole-answer pattern goes to the LLM.
"""

from dataclasses import dataclass
import re
import unicodedata

from app.domain.models import DomainId, Speaker, Turn
from app.domain.registry import Registry


_GREETING = "어르신, 안녕하세요. 돌봄이음이에요. 잠깐 안부 여쭤봐도 될까요?"
GREETING_ECHO = "네, 하나씩 여쭤볼게요."
_GREETING_ACKS = ("네, 안부를 하나씩 여쭐게요.", GREETING_ECHO)
_CONSENT = re.compile(r"(?:네|예|응)(?:\s*(?:,\s*)?(?:좋아요|괜찮아요|말씀하세요|물어보세요))?")
_AFFIRMATIVE_PREFIX = r"(?:(?:네|예)(?:,\s*|\s+))?"
_CONFLICTING_PERIOD = re.compile(r"어제|어젯|그제|엊그제|지난|저번|예전|작년|내일|모레|나중|앞으로")
_YES = frozenset({"네", "예", "응"})
_NO = frozenset({"아니요", "아니오", "아뇨"})


@dataclass(frozen=True)
class _Rule:
    domain: DomainId
    item: str
    pattern: re.Pattern[str]
    acknowledgments: tuple[str, ...]
    question_contains: tuple[str, ...] = ()


@dataclass(frozen=True)
class _YesNoRule:
    domain: DomainId
    item: str
    yes: tuple[str, ...]
    no: tuple[str, ...] = ()


# Exact questions, never polarity inferred from item name or a substring.
# In particular, "잘 ...?" + "아니요" may mean a partial/missed service or dose,
# so it must not be paraphrased as complete nonreceipt/nonadherence.
# "빠뜨린 적은 없으세요?" is also excluded: Korean bare yes/no can agree with
# the negative question or contradict it. Composite/conditional questions and
# numeric/scale items have no bare yes/no acknowledgment here.
_YES_NO_RULES = {
    "오늘 드셔야 할 약은 챙겨 드셨어요?": _YesNoRule(
        DomainId.MEDICATION, "missed_dose", ("약은 드셨군요.", "약을 드셨군요.")),
    "요즘 약 드시는 걸 깜빡하신 적이 있으세요?": _YesNoRule(
        DomainId.MEDICATION, "missed_dose",
        ("약을 깜빡하신 적이 있으시군요.", "약을 깜빡하셨던 적이 있으시군요."),
        ("약을 깜빡하신 적은 없으시군요.", "약을 잊으신 적은 없으시군요.")),
    "저녁에 드시기로 한 약은 요즘 잘 챙겨 드세요?": _YesNoRule(
        DomainId.MEDICATION, "missed_dose", ("저녁 약은 챙겨 드시는군요.", "저녁 약을 챙겨 드시는군요.")),
    "아침과 저녁에 드시기로 한 약은 요즘 잘 챙겨 드세요?": _YesNoRule(
        DomainId.MEDICATION, "missed_dose",
        ("아침과 저녁 약은 챙겨 드시는군요.", "아침저녁 약은 챙겨 드시는군요.")),
    "이번 주에 식사 배달은 잘 받으셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received", ("식사 배달은 잘 받으셨군요.", "식사 배달을 잘 받으셨군요.")),
    "이번 주에 방문 요양 선생님은 잘 오셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("방문 요양 선생님은 잘 오셨군요.", "방문 요양 선생님이 잘 오셨군요.")),
    "이번 주에 이동 지원 서비스는 잘 이용하셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("이동 지원 서비스는 잘 이용하셨군요.", "이동 지원 서비스를 잘 이용하셨군요.")),
    "이번 주에 방문 운동 선생님은 잘 오셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("방문 운동 선생님은 잘 오셨군요.", "방문 운동 선생님이 잘 오셨군요.")),
    "이번 주에 안부 확인 연락은 잘 받으셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("안부 확인 연락은 잘 받으셨군요.", "안부 확인 연락을 잘 받으셨군요.")),
    "이번 주에 정서 지원 상담은 잘 받으셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("정서 지원 상담은 잘 받으셨군요.", "정서 지원 상담을 잘 받으셨군요.")),
    "이번 주에 가사 지원 서비스는 잘 받으셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("가사 지원 서비스는 잘 받으셨군요.", "가사 지원 서비스를 잘 받으셨군요.")),
    "이번 주에 연계된 서비스는 잘 받으셨어요?": _YesNoRule(
        DomainId.SERVICE_USE, "service_received",
        ("연계된 서비스는 잘 받으셨군요.", "연계된 서비스를 잘 받으셨군요.")),
}


def _rule(domain: DomainId, item: str, pattern: str, *acknowledgments: str,
          question_contains: tuple[str, ...] = ()) -> _Rule:
    return _Rule(domain, item, re.compile(_AFFIRMATIVE_PREFIX + pattern), acknowledgments,
                 question_contains)


_RULES = tuple(
    _rule(
        DomainId.MEAL, "meals_per_day",
        rf"(?:(?:요즘(?:은)?|평소(?:에는|엔|는)?|보통|매일)\s*)?"
        rf"(?:하루(?:에)?\s*)?(?:{word}|{number})\s*끼(?:니)?(?:씩|만)?"
        rf"(?:\s*(?:먹어요|먹습니다|먹고\s*있어요|먹고\s*있습니다)|요)?",
        f"하루 {word} 끼 드시는군요.", f"{word} 끼씩 드시는군요.",
    )
    for number, word in ((1, "한"), (2, "두"), (3, "세"))
) + (
    _rule(DomainId.MEDICATION, "missed_dose",
          r"(?:오늘(?:은)?\s*)?약(?:은|을)?\s*(?:잘\s*)?(?:챙겨\s*)?먹었(?:어요|습니다)",
          "약은 드셨군요.", "약을 드셨군요."),
    _rule(DomainId.MEDICATION, "missed_dose",
          r"(?:요즘(?:은)?\s*)?약(?:은|을)?\s*(?:잘\s*)?(?:챙겨\s*)?먹(?:어요|습니다)",
          "약은 드시는군요.", "약을 드시는군요."),
    _rule(DomainId.MEDICATION, "missed_dose",
          r"(?:오늘(?:은)?\s*)?약(?:은|을)?\s*(?:깜빡해서\s*)?못\s*먹었(?:어요|습니다)",
          "약을 못 드셨군요.", "약은 못 드셨군요."),
    _rule(DomainId.MEDICATION, "missed_dose",
          r"(?:오늘(?:은)?\s*)?약(?:은|을)?\s*안\s*먹었(?:어요|습니다)",
          "약을 안 드셨군요.", "약은 안 드셨군요."),
    _rule(DomainId.MEDICATION, "missed_dose",
          r"약(?:은|을)?\s*깜빡했(?:어요|습니다)",
          "약을 깜빡하셨군요.", "약은 깜빡하셨군요."),
    _rule(DomainId.PAIN, "pain_level",
          r"(?:요즘(?:은)?\s*)?아픈\s*(?:곳|데)(?:은|는|이|가)?\s*없(?:어요|습니다)",
          "아픈 곳은 없으시군요.", "아프신 데는 없으시군요."),
    _rule(DomainId.PAIN, "pain_level",
          r"(?:요즘(?:은)?\s*)?(?:아프지\s*않아요|안\s*아파요)",
          "아프지는 않으시군요.", "아프지는 않으시네요."),
    _rule(DomainId.MOOD, "mood",
          r"(?:요즘(?:은)?\s*)?(?:기분(?:은|이)?\s*)?좋(?:아요|습니다)",
          "기분이 좋으시군요.", "기분은 좋으시군요."),
    _rule(DomainId.SERVICE_USE, "service_received",
          r"(?:서비스(?:는|를)?\s*)?(?:잘\s*)?받았(?:어요|습니다)",
          "서비스를 받으셨군요.", "서비스는 받으셨군요."),
    _rule(DomainId.SERVICE_USE, "service_received",
          r"(?:선생님(?:이|은)?\s*)?잘\s*오셨어요",
          "선생님이 잘 오셨군요.", "선생님은 잘 오셨군요.",
          question_contains=("선생님", "요양보호사")),
    _rule(DomainId.SERVICE_USE, "dissatisfaction",
          r"(?:서비스(?:는|가)?\s*)?마음에\s*들어요",
          "서비스가 마음에 드시는군요.", "받으시는 서비스가 마음에 드시는군요."),
    _rule(DomainId.SERVICE_USE, "dissatisfaction",
          r"(?:서비스(?:는|가)?\s*)?마음에\s*들었(?:어요|습니다)",
          "서비스가 마음에 드셨군요.", "받으신 서비스가 마음에 드셨군요."),
    _rule(DomainId.SERVICE_USE, "dissatisfaction",
          r"(?:서비스(?:는|가)?\s*)?만족(?:해요|합니다)",
          "서비스에 만족하시는군요.", "받으시는 서비스에 만족하시는군요."),
    _rule(DomainId.SERVICE_USE, "dissatisfaction",
          r"(?:서비스(?:는|가)?\s*)?좋(?:아요|습니다)",
          "서비스가 마음에 드시는군요.", "받으시는 서비스가 마음에 드시는군요."),
)


def fast_acknowledgment_texts() -> frozenset[str]:
    """Finite trusted statements that may be added to the fixed speech cache."""
    return frozenset((*_GREETING_ACKS, *(text for rule in _RULES for text in rule.acknowledgments),
                      *(text for rule in _YES_NO_RULES.values() for text in (*rule.yes, *rule.no))))


def anticipated_acknowledgments(question: str, registry: Registry) -> tuple[str, ...]:
    """Catalog-only candidates for audio warming, never assumed elder answers."""
    if question == _GREETING:
        return _GREETING_ACKS[:1]
    contexts = [(domain.id,item) for domain in registry.values()
                for text,item in domain.question_items.items() if text == question]
    if len(contexts) != 1:
        return ()
    domain_id,item = contexts[0]
    candidates = []
    boolean = _YES_NO_RULES.get(question)
    if boolean and (boolean.domain,boolean.item) == (domain_id,item):
        candidates.extend(choice[0] for choice in (boolean.yes,boolean.no) if choice)
    candidates.extend(rule.acknowledgments[0] for rule in _RULES
        if (rule.domain,rule.item) == (domain_id,item)
        and (not rule.question_contains or any(part in question for part in rule.question_contains)))
    return tuple(dict.fromkeys(candidates))


def _not_repeated(choices: tuple[str, ...], turns: list[Turn]) -> str:
    for choice in choices:
        if not any(turn.speaker == Speaker.AI and (
            turn.text == choice or turn.text.startswith(choice + " ")
        ) for turn in turns[-6:]):
            return choice
    # An empty string explicitly means "recognized, omit a repeated prefix".
    return ""


def fast_acknowledgment(turns: list[Turn], registry: Registry) -> str | None:
    """Return a literal acknowledgment, '' for repetition, or None for the LLM.

    Only the immediately preceding AI question can provide answer context.
    Whole-utterance matching excludes corrections, extra symptoms, mixed
    negatives, multiple counts, names, instructions, and complex clauses.
    """
    if len(turns) < 2 or turns[-1].speaker != Speaker.ELDER or turns[-2].speaker != Speaker.AI:
        return None
    answer = unicodedata.normalize("NFC", turns[-1].text).strip()
    if len(answer) > 100 or any(marker in answer for marker in ("\n", "\r", "?", "？")):
        return None
    if answer.endswith((".", "!", "。", "！")):
        answer = answer[:-1].rstrip()
    question_turn = turns[-2].text.rstrip()
    if question_turn == _GREETING:
        return _not_repeated(_GREETING_ACKS, turns) if _CONSENT.fullmatch(answer) else None

    contexts = {
        (domain.id, item, question)
        for domain in registry.values()
        for question in domain.questions
        if question_turn.endswith(question)
        if (item := domain.question_items.get(question) or (
            domain.question_item if question == domain.questions[0] else None
        )) is not None
    }
    # A personalized question can end with another catalog question (for
    # example "아침과 저녁..." / "저녁..."). Prefer the longest exact suffix.
    if contexts:
        longest = max(len(context[2]) for context in contexts)
        contexts = {context for context in contexts if len(context[2]) == longest}
    # Conflicting metadata for that exact question must not pick by order.
    if len(contexts) != 1:
        return None
    domain_id, item, question = contexts.pop()
    if _CONFLICTING_PERIOD.search(answer) or ("오늘" in answer and "오늘" not in question):
        return None
    if "오늘" in question and re.search(r"요즘|평소|매일|하루", answer):
        return None
    if answer in _YES or answer in _NO:
        yes_no_rule = _YES_NO_RULES.get(question)
        if (yes_no_rule is None or (yes_no_rule.domain, yes_no_rule.item) != (domain_id, item)
                or not any(spec.key == item and spec.kind == "bool" for spec in registry[domain_id].items)):
            return None
        choices = yes_no_rule.yes if answer in _YES else yes_no_rule.no
        return _not_repeated(choices, turns) if choices else None
    for rule in _RULES:
        if rule.domain != domain_id or rule.item != item:
            continue
        if rule.question_contains and not any(part in question for part in rule.question_contains):
            continue
        if rule.pattern.fullmatch(answer):
            return _not_repeated(rule.acknowledgments, turns)
    return None
