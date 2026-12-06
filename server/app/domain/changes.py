from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta, timezone

from app.domain.models import (
    Certainty,
    ChangeRule,
    DomainId,
    Fact,
    ObservationPeriod,
    Session,
    Severity,
)
from app.domain.registry import Registry

KOREA_TIME = timezone(timedelta(hours=9))
ItemObservations = dict[tuple[DomainId, str], dict[ObservationPeriod, Fact]]


@dataclass(frozen=True)
class ChangeMatch:
    rule_id: str
    severity: Severity
    evidence: tuple[Fact, ...]


def _confirmed_observations(session: Session, facts: Sequence[Fact]) -> ItemObservations:
    observations: ItemObservations = {}
    for fact in facts:
        quote = (fact.evidence_quote or "").strip()
        if (
            fact.session_id != session.id
            or fact.certainty != Certainty.CONFIRMED
            or fact.period == ObservationPeriod.EARLIER
            or fact.evidence_turn is None
            or not quote
        ):
            continue
        periods = observations.setdefault((fact.domain, fact.item), {})
        previous = periods.get(fact.period)
        if previous is None or fact.evidence_turn > previous.evidence_turn:
            periods[fact.period] = fact.model_copy(update={"evidence_quote": quote})
    return observations


def _observation_day(session: Session, fact: Fact) -> date | None:
    at = next((turn.at for turn in session.turns if turn.index == fact.evidence_turn), None)
    at = at or session.ended_at or session.started_at
    if at is None:
        return None
    return at.astimezone(KOREA_TIME).date() if at.tzinfo else at.date()


def _distinct_observations(
    rule: ChangeRule,
    key: tuple[DomainId, str],
    visits: list[tuple[Session, ItemObservations]],
) -> list[Fact]:
    observations: list[Fact] = []
    observed_days: set[date] = set()
    for session, items in visits:
        periods = items.get(key, {})
        today = periods.get(ObservationPeriod.TODAY)
        since_last = periods.get(ObservationPeriod.SINCE_LAST)
        if today is not None and _observation_day(session, today) in observed_days:
            today = None
        if rule.kind == "event":
            # A fall earlier this interval still counts even when the elder says they did not fall today.
            fact = next(
                (f for f in (since_last, today) if f is not None and f.value == rule.equals),
                since_last or today,
            )
        else:
            fact = today or since_last
        if fact is None:
            continue
        observations.append(fact)
        # A later 'today' answer may retell a recent positive event on the same calendar day.
        fills_day = fact.value == rule.equals if rule.kind == "event" else fact.period == ObservationPeriod.TODAY
        if fills_day:
            day = _observation_day(session, fact)
            if day is not None:
                observed_days.add(day)
    return observations


def _evidence(rule: ChangeRule, observations: list[Fact]) -> tuple[Fact, ...]:
    if rule.kind == "event":
        needed = rule.occurrences
        if needed == 1:
            latest = observations[-1]
            return (latest,) if latest.value == rule.equals else ()
        # Emit as the streak reaches the threshold. A confirmed nonmatch re-arms the rule.
        preceding = observations[-needed - 1] if len(observations) > needed else None
        recent = observations[-needed:]
        reached = (
            len(recent) == needed
            and all(fact.value == rule.equals for fact in recent)
            and (preceding is None or preceding.value != rule.equals)
        )
        return tuple(recent) if reached else ()

    # A two-step decrease has three readings, such as 3 → 2 → 1.
    needed = rule.sessions
    recent = observations[-needed:]
    preceding = observations[-needed - 1] if len(observations) > needed else None
    direction = -1 if rule.kind == "decrease" else 1

    def moved(previous: Fact, current: Fact) -> bool:
        return (
            type(previous.value) is int
            and type(current.value) is int
            and direction * (current.value - previous.value) > 0
        )

    reached = (
        len(recent) == needed
        and all(moved(a, b) for a, b in zip(recent, recent[1:]))
        and (preceding is None or not moved(preceding, recent[0]))
    )
    return tuple(recent) if reached else ()


def evaluate_changes(
    registry: Registry,
    current: Session,
    facts: Sequence[Fact],
    history: Iterable[tuple[Session, Sequence[Fact]]],
) -> list[ChangeMatch]:
    """Evaluate this visit against earlier visits supplied in chronological order.

    Unknowns and visits without screened facts leave the sequence of confirmed
    observations unchanged. Each item contributes at most one reading per visit.
    """
    current_observations = _confirmed_observations(current, facts)
    if not current_observations:
        return []
    visits = [
        (session, _confirmed_observations(session, session_facts))
        for session, session_facts in history
        if session.client_id == current.client_id and session.id != current.id
    ]
    visits.append((current, current_observations))
    matches: list[ChangeMatch] = []
    for domain in registry.values():
        for rule in domain.rules:
            key = (domain.id, rule.item)
            if key not in current_observations:
                continue
            observations = _distinct_observations(rule, key, visits)
            if observations and observations[-1].session_id == current.id:
                evidence = _evidence(rule, observations)
                if evidence:
                    matches.append(ChangeMatch(rule.id, rule.severity, evidence))
    return matches
