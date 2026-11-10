from __future__ import annotations

from dataclasses import dataclass, replace
from enum import StrEnum
from typing import TypeAlias

from app.domain.models import AlertSource, DomainId, SessionState, Severity
from app.safety.emergency import EmergencyHit, Level


@dataclass(frozen=True)
class AgendaItem:
    domain: DomainId
    question: str


@dataclass(frozen=True)
class Greeting:
    pass


@dataclass(frozen=True)
class Checking:
    cursor: int


@dataclass(frozen=True)
class Closing:
    pass


@dataclass(frozen=True)
class Ended:
    outcome: SessionState


ResumePhase: TypeAlias = Greeting | Checking | Closing | Ended


@dataclass(frozen=True)
class Confirming:
    category: str
    resume: ResumePhase


Phase: TypeAlias = ResumePhase | Confirming


@dataclass(frozen=True)
class DialogueState:
    phase: Phase
    silences: int = 0


@dataclass(frozen=True)
class ElderSaid:
    text: str
    hit: EmergencyHit | None
    negative: bool


@dataclass(frozen=True)
class NoResponse:
    pass


class SayKind(StrEnum):
    GREETING = "greeting"
    QUESTION = "question"
    CLOSING = "closing"
    GOODBYE = "goodbye"
    REPROMPT = "reprompt"
    EMERGENCY_CONFIRM = "emergency_confirm"
    EMERGENCY_GUIDANCE = "emergency_guidance"
    NO_ANSWER_GOODBYE = "no_answer_goodbye"


@dataclass(frozen=True)
class Say:
    kind: SayKind
    domain: DomainId | None = None
    question: str | None = None
    category: str | None = None
    after_confirm: bool = False
    repeat: SayKind | None = None


@dataclass(frozen=True)
class RaiseAlert:
    severity: Severity
    source: AlertSource
    rule_id: str
    evidence_quote: str | None


Action: TypeAlias = Say | RaiseAlert


class DialogueEnded(Exception):
    pass


def start(agenda) -> tuple[DialogueState, list[Action]]:
    return DialogueState(Greeting()), [Say(SayKind.GREETING)]


def advance(phase: ResumePhase, agenda) -> ResumePhase:
    match phase:
        case Greeting():
            return Checking(0) if agenda else Closing()
        case Checking(cursor):
            return Checking(cursor + 1) if cursor + 1 < len(agenda) else Closing()
        case Closing():
            return Ended(SessionState.COMPLETED)
    raise DialogueEnded()


def entry(phase: ResumePhase, agenda) -> Say:
    match phase:
        case Greeting():
            return Say(SayKind.GREETING)
        case Checking(cursor):
            item = agenda[cursor]
            return Say(SayKind.QUESTION, domain=item.domain, question=item.question)
        case Closing():
            return Say(SayKind.CLOSING)
        case Ended(SessionState.COMPLETED):
            return Say(SayKind.GOODBYE)
    raise DialogueEnded()


def escalate(category, quote, rule_id) -> tuple[DialogueState, list[Action]]:
    return DialogueState(Ended(SessionState.ESCALATED)), [
        Say(SayKind.EMERGENCY_GUIDANCE, category=category),
        RaiseAlert(Severity.URGENT, AlertSource.EMERGENCY_RULE, rule_id, quote),
    ]


def step(state: DialogueState, event: ElderSaid | NoResponse, agenda,
         max_silences: int) -> tuple[DialogueState, list[Action]]:
    phase = state.phase
    if isinstance(phase, Ended):
        raise DialogueEnded()
    if isinstance(event, ElderSaid):
        if isinstance(phase, Confirming):
            if event.hit is not None or not event.negative:
                category = (event.hit.category if event.hit and event.hit.level == Level.CERTAIN
                            else phase.category)
                return escalate(category, event.text, f"emergency.{category}")
            return DialogueState(phase.resume), [replace(entry(phase.resume, agenda), after_confirm=True)]
        if event.hit:
            if event.hit.level == Level.CERTAIN:
                return escalate(event.hit.category, event.text, f"emergency.{event.hit.category}")
            return DialogueState(Confirming(event.hit.category, advance(phase, agenda))), [
                Say(SayKind.EMERGENCY_CONFIRM, category=event.hit.category)
            ]
        next_phase = advance(phase, agenda)
        return DialogueState(next_phase), [entry(next_phase, agenda)]
    if isinstance(phase, Confirming):
        return escalate(phase.category, None, f"emergency.{phase.category}.unanswered")
    silences = state.silences + 1
    if silences >= max_silences:
        return DialogueState(Ended(SessionState.NO_ANSWER), silences), [
            Say(SayKind.NO_ANSWER_GOODBYE),
            RaiseAlert(Severity.WATCH, AlertSource.NO_ANSWER, "no_answer", None),
        ]
    repeated = entry(phase, agenda)
    return DialogueState(phase, silences), [
        Say(SayKind.REPROMPT, domain=repeated.domain, question=repeated.question, repeat=repeated.kind)
    ]
