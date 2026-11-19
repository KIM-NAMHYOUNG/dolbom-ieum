import pytest

from app.dialogue.machine import (
    AgendaItem, Checking, Closing, Confirming, DialogueEnded, DialogueState, ElderSaid,
    Ended, Greeting, NoResponse, RaiseAlert, Say, SayKind, start, step,
)
from app.domain.models import AlertSource, DomainId, SessionState, Severity
from app.safety.emergency import EmergencyHit, Level

AGENDA = (AgendaItem(DomainId.MEAL, "식사는요?"), AgendaItem(DomainId.SLEEP, "잠은요?"))
BENIGN = ElderSaid("그냥 그래요", None, False)
CERTAIN = EmergencyHit("physical", Level.CERTAIN, "숨못쉬", "숨못쉬")
AMBIGUOUS = EmergencyHit("self_harm", Level.AMBIGUOUS, "죽겠", "죽겠")
ESCALATED = (DialogueState(Ended(SessionState.ESCALATED)), [
    Say(SayKind.EMERGENCY_GUIDANCE, category="physical"),
    RaiseAlert(Severity.URGENT, AlertSource.EMERGENCY_RULE, "emergency.physical", "숨 못 쉬겠어"),
])


def test_start():
    assert start(AGENDA) == (DialogueState(Greeting()), [Say(SayKind.GREETING)])
    assert start(()) == (DialogueState(Greeting()), [Say(SayKind.GREETING)])


@pytest.mark.parametrize("phase, agenda, expected", [
    (Greeting(), AGENDA, (DialogueState(Checking(0)), [Say(SayKind.QUESTION, DomainId.MEAL, "식사는요?")])),
    (Greeting(), (), (DialogueState(Closing()), [Say(SayKind.CLOSING)])),
    (Checking(0), AGENDA, (DialogueState(Checking(1)), [Say(SayKind.QUESTION, DomainId.SLEEP, "잠은요?")])),
    (Checking(1), AGENDA, (DialogueState(Closing()), [Say(SayKind.CLOSING)])),
    (Closing(), AGENDA, (DialogueState(Ended(SessionState.COMPLETED)), [Say(SayKind.GOODBYE)])),
])
def test_ordinary_advance_resets_silence(phase, agenda, expected):
    assert step(DialogueState(phase, 1), BENIGN, agenda, 2) == expected


@pytest.mark.parametrize("phase", [Greeting(), Checking(0), Checking(1), Closing()])
def test_certain_escalation(phase):
    assert step(DialogueState(phase, 1), ElderSaid("숨 못 쉬겠어", CERTAIN, True), AGENDA, 2) == ESCALATED


@pytest.mark.parametrize("phase, resume", [
    (Greeting(), Checking(0)), (Checking(0), Checking(1)),
    (Checking(1), Closing()), (Closing(), Ended(SessionState.COMPLETED)),
])
def test_ambiguous_asks_confirmation_and_saves_advanced_phase(phase, resume):
    assert step(DialogueState(phase, 1), ElderSaid("죽겠어", AMBIGUOUS, False), AGENDA, 2) == (
        DialogueState(Confirming("self_harm", resume, "죽겠어")),
        [Say(SayKind.EMERGENCY_CONFIRM, category="self_harm")],
    )


@pytest.mark.parametrize("resume, say", [
    (Checking(0), Say(SayKind.QUESTION, DomainId.MEAL, "식사는요?", after_confirm=True)),
    (Checking(1), Say(SayKind.QUESTION, DomainId.SLEEP, "잠은요?", after_confirm=True)),
    (Closing(), Say(SayKind.CLOSING, after_confirm=True)),
    (Ended(SessionState.COMPLETED), Say(SayKind.GOODBYE, after_confirm=True)),
])
def test_clear_denial_resumes(resume, say):
    assert step(DialogueState(Confirming("self_harm", resume), 1),
                ElderSaid("아니 괜찮아", None, True), AGENDA, 2) == (DialogueState(resume), [
                    say, RaiseAlert(Severity.WATCH, AlertSource.EMERGENCY_RULE, "emergency.self_harm.denied", None),
                ])


def test_confirmation_new_certain_hit_takes_priority():
    assert step(DialogueState(Confirming("self_harm", Closing()), 1),
                ElderSaid("숨 못 쉬겠어", CERTAIN, True), AGENDA, 2) == ESCALATED


@pytest.mark.parametrize("hit, negative", [(None, False), (AMBIGUOUS, True), (AMBIGUOUS, False)])
def test_confirmation_not_clear_denial_escalates_original_category(hit, negative):
    assert step(DialogueState(Confirming("abuse", Checking(0)), 1),
                ElderSaid("잘 모르겠어", hit, negative), AGENDA, 2) == (
        DialogueState(Ended(SessionState.ESCALATED)), [
            Say(SayKind.EMERGENCY_GUIDANCE, category="abuse"),
            RaiseAlert(Severity.URGENT, AlertSource.EMERGENCY_RULE, "emergency.abuse", "잘 모르겠어"),
        ],
    )


def test_confirmation_no_response_escalates_immediately():
    assert step(DialogueState(Confirming("abuse", Closing())), NoResponse(), AGENDA, 2) == (
        DialogueState(Ended(SessionState.ESCALATED)), [
            Say(SayKind.EMERGENCY_GUIDANCE, category="abuse"),
            RaiseAlert(Severity.URGENT, AlertSource.EMERGENCY_RULE, "emergency.abuse.unanswered", None),
        ],
    )


@pytest.mark.parametrize("phase, expected_say", [
    (Greeting(), Say(SayKind.REPROMPT, repeat=SayKind.GREETING)),
    (Checking(0), Say(SayKind.REPROMPT, DomainId.MEAL, "식사는요?", repeat=SayKind.QUESTION)),
    (Closing(), Say(SayKind.REPROMPT, repeat=SayKind.CLOSING)),
])
def test_silence_reprompts_current_phase(phase, expected_say):
    assert step(DialogueState(phase), NoResponse(), AGENDA, 2) == (
        DialogueState(phase, 1), [expected_say],
    )


@pytest.mark.parametrize("phase", [Greeting(), Checking(0), Closing()])
@pytest.mark.parametrize("silences, limit", [(1, 2), (0, 1), (2, 3)])
def test_silence_limit(phase, silences, limit):
    assert step(DialogueState(phase, silences), NoResponse(), AGENDA, limit) == (
        DialogueState(Ended(SessionState.NO_ANSWER), limit), [
            Say(SayKind.NO_ANSWER_GOODBYE),
            RaiseAlert(Severity.WATCH, AlertSource.NO_ANSWER, "no_answer", None),
        ],
    )


@pytest.mark.parametrize("outcome", [SessionState.COMPLETED, SessionState.ESCALATED, SessionState.NO_ANSWER])
@pytest.mark.parametrize("event", [BENIGN, NoResponse()])
def test_ended_rejects_events(outcome, event):
    with pytest.raises(DialogueEnded):
        step(DialogueState(Ended(outcome)), event, AGENDA, 2)
