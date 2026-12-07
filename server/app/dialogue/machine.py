from __future__ import annotations

from dataclasses import dataclass, replace
from enum import StrEnum
from typing import TypeAlias

from app.domain.models import AlertSource, DomainId, ObservationPeriod, SessionState, Severity
from app.safety.emergency import EmergencyHit, Level


@dataclass(frozen=True)
class AgendaItem:
    # None for the welfare tip, which asks nothing about the person's condition.
    domain: DomainId | None
    question: str
    item: str | None = None
    reason: str = "primary"
    period: ObservationPeriod | None = None
    question_id: str | None = None
    questionnaire_version: str | None = None
    source_ids: tuple[str, ...] = ()
    welfare_id: str | None = None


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
    trigger_quote: str | None = None


Phase: TypeAlias = ResumePhase | Confirming


@dataclass(frozen=True)
class DialogueState:
    phase: Phase
    silences: int = 0
    clarified: tuple[int, ...] = ()


class Heard(StrEnum):
    """How the person took the question."""

    ANSWER = "answer"
    OFF_TOPIC = "off_topic"
    ASKS = "asks"
    WHO = "who"
    REPEAT = "repeat"
    LATER = "later"


@dataclass(frozen=True)
class Reading:
    heard: Heard = Heard.ANSWER
    echo: str = ""


@dataclass(frozen=True)
class ElderSaid:
    text: str
    hit: EmergencyHit | None
    negative: bool
    unclear: bool = False
    intent: str | None = None
    reading: Reading = Reading()


@dataclass(frozen=True)
class NoResponse:
    pass


@dataclass(frozen=True)
class EndRequested:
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
    CLARIFY = "clarify"
    REPEAT = "repeat"
    WAIT = "wait"


@dataclass(frozen=True)
class Say:
    kind: SayKind
    domain: DomainId | None = None
    question: str | None = None
    category: str | None = None
    after_confirm: bool = False
    repeat: SayKind | None = None
    item: str | None = None
    reason: str = "primary"
    period: ObservationPeriod | None = None
    reading: Reading = Reading()


@dataclass(frozen=True)
class RaiseAlert:
    severity: Severity
    source: AlertSource
    rule_id: str
    evidence_quote: str | None


Action: TypeAlias = Say | RaiseAlert


class DialogueEnded(Exception):
    pass


GREETING_PLACE = -1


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
            return Say(SayKind.QUESTION, domain=item.domain, question=item.question,
                       item=item.item, reason=item.reason, period=item.period)
        case Closing():
            return Say(SayKind.CLOSING)
        case Ended(SessionState.COMPLETED):
            return Say(SayKind.GOODBYE)
    raise DialogueEnded()


def stop(phase: ResumePhase, agenda) -> tuple[DialogueState, list[Action]]:
    # By the welfare tip or the closing prompt every question has been asked.
    asked_all = isinstance(phase, Closing) or (isinstance(phase, Checking) and agenda[phase.cursor].domain is None)
    outcome = SessionState.COMPLETED if asked_all else SessionState.STOPPED
    return DialogueState(Ended(outcome)), [Say(SayKind.GOODBYE)]


def escalate(category, quote, rule_id) -> tuple[DialogueState, list[Action]]:
    return DialogueState(Ended(SessionState.ESCALATED)), [
        Say(SayKind.EMERGENCY_GUIDANCE, category=category),
        RaiseAlert(Severity.URGENT, AlertSource.EMERGENCY_RULE, rule_id, quote),
    ]


def step(state: DialogueState, event: ElderSaid | NoResponse | EndRequested, agenda,
         max_silences: int) -> tuple[DialogueState, list[Action]]:
    phase = state.phase
    if isinstance(phase, Ended):
        raise DialogueEnded()
    if isinstance(event, EndRequested):
        if isinstance(phase, Confirming):
            return escalate(phase.category, phase.trigger_quote, f"emergency.{phase.category}.ended")
        return stop(phase, agenda)
    if isinstance(event, ElderSaid):
        if isinstance(phase, Confirming):
            if event.hit is not None or not event.negative:
                category = (event.hit.category if event.hit and event.hit.level == Level.CERTAIN
                            else phase.category)
                return escalate(category, event.text, f"emergency.{category}")
            return DialogueState(phase.resume), [
                replace(entry(phase.resume, agenda), after_confirm=True),
                RaiseAlert(
                    Severity.WATCH, AlertSource.EMERGENCY_RULE,
                    f"emergency.{phase.category}.denied", phase.trigger_quote,
                ),
            ]
        if event.hit:
            if event.hit.level == Level.CERTAIN:
                return escalate(event.hit.category, event.text, f"emergency.{event.hit.category}")
            return DialogueState(Confirming(event.hit.category, advance(phase, agenda), event.text)), [
                Say(SayKind.EMERGENCY_CONFIRM, category=event.hit.category)
            ]
        heard = event.reading.heard
        tip = isinstance(phase, Checking) and agenda[phase.cursor].domain is None
        expects_answer = not tip and isinstance(phase, (Greeting, Checking))
        if event.intent == "stop" or (expects_answer and heard == Heard.LATER):
            return stop(phase, agenda)
        if event.intent in ("repeat", "wait"):
            repeated = entry(phase, agenda)
            return DialogueState(phase, clarified=state.clarified), [replace(
                repeated, kind=SayKind.REPEAT if event.intent == "repeat" else SayKind.WAIT,
                repeat=repeated.kind,
            )]
        place = phase.cursor if isinstance(phase, Checking) else GREETING_PLACE
        missed = event.unclear or heard in (Heard.ASKS, Heard.WHO, Heard.REPEAT) or (
            heard == Heard.OFF_TOPIC and isinstance(phase, Checking))
        if expects_answer and missed and place not in state.clarified:
            return DialogueState(phase, clarified=(*state.clarified, place)), [
                replace(entry(phase, agenda), kind=SayKind.CLARIFY, reading=event.reading),
            ]
        next_phase = advance(phase, agenda)
        # Staff read the reply to a welfare tip, so only a question back gets a response here.
        reading = Reading() if tip and heard != Heard.ASKS else event.reading
        return DialogueState(next_phase, clarified=state.clarified), [
            replace(entry(next_phase, agenda), reading=reading),
        ]
    if isinstance(phase, Confirming):
        return escalate(phase.category, phase.trigger_quote, f"emergency.{phase.category}.unanswered")
    silences = state.silences + 1
    if silences >= max_silences:
        return DialogueState(Ended(SessionState.NO_ANSWER), silences), [
            Say(SayKind.NO_ANSWER_GOODBYE),
            RaiseAlert(Severity.WATCH, AlertSource.NO_ANSWER, "no_answer", None),
        ]
    repeated = entry(phase, agenda)
    return DialogueState(phase, silences, state.clarified), [
        Say(SayKind.REPROMPT, domain=repeated.domain, question=repeated.question, repeat=repeated.kind,
            item=repeated.item, reason=repeated.reason, period=repeated.period)
    ]
