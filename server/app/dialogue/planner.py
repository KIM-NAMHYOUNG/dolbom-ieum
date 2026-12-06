from collections.abc import Iterable
import re

from app.dialogue.machine import AgendaItem
from app.domain.models import Certainty, DomainId, Fact, ObservationPeriod, SupportPlan
from app.domain.registry import Registry


_GOALS = {
    DomainId.MEAL: r"식사|끼니|먹|입맛",
    DomainId.MEDICATION: r"복약|약을|약은|약 |혈압약",
    DomainId.MOBILITY: r"외출|바깥|이동|걷|보행",
    DomainId.PAIN: r"통증|아프|아픔",
    DomainId.MOOD: r"기분|외로|적적|말벗|정서",
    DomainId.SLEEP: r"수면|잠|주무",
    DomainId.HYGIENE: r"목욕|씻|위생",
    DomainId.HOUSEWORK: r"청소|빨래|집안일|가사",
    DomainId.SERVICE_USE: r"서비스|지원.*만족",
    DomainId.FALL_SAFETY: r"넘어|낙상|휘청",
}
_SUPPLEMENTARY_GOALS = {
    (DomainId.MEAL, "appetite"): r"입맛|식욕",
    (DomainId.MOBILITY, "walking_difficulty"): r"걷|보행",
    (DomainId.MOOD, "lonely"): r"외로|적적|말벗|정서",
    (DomainId.FALL_SAFETY, "near_fall"): r"휘청|넘어질 뻔",
}
_SERVICE_QUESTIONS = {
    "식사 배달": "이번 주에 식사 배달은 잘 받으셨어요?",
    "방문 요양": "이번 주에 방문 요양 선생님은 잘 오셨어요?",
    "이동 지원": "이번 주에 이동 지원 서비스는 잘 이용하셨어요?",
    "방문 운동": "이번 주에 방문 운동 선생님은 잘 오셨어요?",
    "안부 확인": "이번 주에 안부 확인 연락은 잘 받으셨어요?",
    "정서 지원": "이번 주에 정서 지원 상담은 잘 받으셨어요?",
    "가사 지원": "이번 주에 가사 지원 서비스는 잘 받으셨어요?",
}


def item_question(registry: Registry, domain: DomainId, item: str) -> str | None:
    spec = registry[domain]
    return next((question for question in spec.questions if spec.question_items.get(question) == item),
                spec.questions[0] if spec.question_item == item else None)


def _personalized_question(registry: Registry, plan: SupportPlan, domain: DomainId, item: str) -> str | None:
    selected = None
    if domain == DomainId.SERVICE_USE and item == "service_received":
        kinds = {service.kind for service in plan.services}
        if not kinds:
            selected = "받기로 한 돌봄 서비스가 있다면 이번 주에는 잘 받으셨어요?"
        elif kinds == {"식사 배달", "방문 요양"}:
            selected = registry[domain].questions[0]
        elif len(kinds) == 1:
            selected = _SERVICE_QUESTIONS.get(next(iter(kinds)), "이번 주에 연계된 서비스는 잘 받으셨어요?")
        else:
            selected = "이번 주에 연계된 서비스는 잘 받으셨어요?"
    if domain == DomainId.MEDICATION and item == "missed_dose":
        schedules = " ".join(medication.schedule for medication in plan.medications)
        if not plan.medications:
            selected = "요즘 드시는 약이 있다면 빠뜨린 적은 없으세요?"
        elif "저녁" in schedules:
            selected = "아침과 저녁에 드시기로 한 약은 요즘 잘 챙겨 드세요?" if "아침" in schedules else \
                "저녁에 드시기로 한 약은 요즘 잘 챙겨 드세요?"
    return selected if selected in registry[domain].questions and \
        registry[domain].question_items.get(selected) == item else None


def plan_agenda(registry: Registry, support_plan: SupportPlan,
                previous_facts: Iterable[Fact] = ()) -> tuple[AgendaItem, ...]:
    """Use trusted catalog questions; a plan selects topics but does not establish facts."""
    pending: set[tuple[DomainId, str, ObservationPeriod]] = set()
    visits: dict[str, list[Fact]] = {}
    for fact in previous_facts:
        visits.setdefault(fact.session_id, []).append(fact)
    chronological = [fact for facts in visits.values() for fact in sorted(
        facts, key=lambda fact: (fact.evidence_turn if fact.evidence_turn is not None else -1,
                                 fact.certainty == Certainty.UNCONFIRMED),
    )]
    for fact in chronological:
        if fact.period == ObservationPeriod.EARLIER:
            continue
        key = (fact.domain, fact.item, fact.period)
        if fact.certainty == Certainty.UNCONFIRMED:
            pending.add(key)
        elif fact.certainty == Certainty.CONFIRMED:
            pending.discard(key)
    goals = " ".join(support_plan.goals)
    goal_domains = [domain for domain, pattern in _GOALS.items() if re.search(pattern, goals)]
    follow_up = [domain for domain in registry if any(key[0] == domain for key in pending)]
    domains = dict.fromkeys([*support_plan.focus_domains, *follow_up, *goal_domains, *registry])
    agenda = []
    for domain in domains:
        spec = registry[domain]
        unresolved = [item.key for item in spec.items if any(
            key[:2] == (domain, item.key) for key in pending
        )]
        primary = [spec.question_item] if spec.question_item else []
        supplementary = [item for (topic, item), pattern in _SUPPLEMENTARY_GOALS.items()
                         if topic == domain and re.search(pattern, goals)]
        if domain == DomainId.SERVICE_USE:
            supplementary.append("dissatisfaction")
        for item in dict.fromkeys([*unresolved, *primary, *supplementary]):
            question = _personalized_question(registry, support_plan, domain, item) or item_question(registry, domain, item)
            if question is None:
                continue
            reason = "follow_up" if item in unresolved else "support_plan" if (
                item in supplementary or question != spec.questions[0]
            ) else "primary"
            agenda.append(AgendaItem(domain, question, item, reason,
                                     ObservationPeriod.TODAY if "오늘" in question else ObservationPeriod.SINCE_LAST))
    return tuple(agenda)
