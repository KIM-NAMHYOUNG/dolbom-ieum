from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class DomainId(StrEnum):
    MEAL = "meal"
    MEDICATION = "medication"
    MOBILITY = "mobility"
    PAIN = "pain"
    MOOD = "mood"
    SLEEP = "sleep"
    HYGIENE = "hygiene"
    HOUSEWORK = "housework"
    SERVICE_USE = "service_use"
    FALL_SAFETY = "fall_safety"


class Certainty(StrEnum):
    CONFIRMED = "confirmed"
    INFERRED = "inferred"
    UNCONFIRMED = "unconfirmed"


class ObservationPeriod(StrEnum):
    TODAY = "today"
    SINCE_LAST = "since_last"
    EARLIER = "earlier"


class Speaker(StrEnum):
    AI = "ai"
    ELDER = "elder"


class SessionState(StrEnum):
    SCHEDULED = "scheduled"
    IN_PROGRESS = "in_progress"
    COMPLETED = "completed"
    STOPPED = "stopped"
    ESCALATED = "escalated"
    NO_ANSWER = "no_answer"


class Severity(StrEnum):
    URGENT = "urgent"
    WARNING = "warning"
    WATCH = "watch"


class AlertSource(StrEnum):
    EMERGENCY_RULE = "emergency_rule"
    CHANGE_RULE = "change_rule"
    NO_ANSWER = "no_answer"


class AlertStatus(StrEnum):
    NEW = "new"
    ACKNOWLEDGED = "acknowledged"
    RESOLVED = "resolved"


class DraftStatus(StrEnum):
    DRAFT = "draft"
    APPROVED = "approved"


class DraftField(StrEnum):
    SERVICE_USE = "service_use"
    SATISFACTION = "satisfaction"
    CONDITION_CHANGE = "condition_change"
    PLAN_REVIEW = "plan_review"
    OVERALL_OPINION = "overall_opinion"


class CountItem(Strict):
    kind: Literal["count"] = "count"
    key: str
    label: str
    unit: str
    min: int
    max: int


class ScaleItem(Strict):
    kind: Literal["scale"] = "scale"
    key: str
    label: str
    min: int
    max: int
    anchors: dict[int, str]


class BoolItem(Strict):
    kind: Literal["bool"] = "bool"
    key: str
    label: str


class ChoiceItem(Strict):
    kind: Literal["choice"] = "choice"
    key: str
    label: str
    options: list[str] = Field(min_length=2)


ItemSpec = Annotated[CountItem | ScaleItem | BoolItem | ChoiceItem, Field(discriminator="kind")]


class DecreaseRule(Strict):
    kind: Literal["decrease"] = "decrease"
    id: str
    item: str
    sessions: int = Field(ge=2)
    severity: Severity


class IncreaseRule(Strict):
    kind: Literal["increase"] = "increase"
    id: str
    item: str
    sessions: int = Field(ge=2)
    severity: Severity


class EventRule(Strict):
    kind: Literal["event"] = "event"
    id: str
    item: str
    equals: StrictBool | StrictStr
    occurrences: int = Field(ge=1)
    severity: Severity


ChangeRule = Annotated[DecreaseRule | IncreaseRule | EventRule, Field(discriminator="kind")]


class DomainSpec(Strict):
    id: DomainId
    label: str
    adl: list[str]
    questions: list[str] = Field(min_length=1)
    question_item: str | None = None
    question_items: dict[str, str] = {}
    items: list[ItemSpec] = Field(min_length=1)
    rules: list[ChangeRule] = []


class Client(Strict):
    id: str
    alias: str
    age_band: str
    living: str
    baseline_adl: dict[str, str] = {}


class ServiceLink(Strict):
    kind: str
    provider: str
    per_week: int = Field(ge=0)


class Medication(Strict):
    name: str
    schedule: str


class Weekday(StrEnum):
    MONDAY = "monday"
    TUESDAY = "tuesday"
    WEDNESDAY = "wednesday"
    THURSDAY = "thursday"
    FRIDAY = "friday"
    SATURDAY = "saturday"
    SUNDAY = "sunday"


class SupportPlan(Strict):
    client: Client
    goals: list[str] = Field(min_length=1)
    services: list[ServiceLink] = []
    medications: list[Medication] = []
    focus_domains: list[DomainId] = []
    checkin_weekdays: list[Weekday] = []


class UpcomingCheckin(Strict):
    client_id: str
    alias: str
    scheduled_for: date


class Turn(Strict):
    index: int = Field(ge=0)
    speaker: Speaker
    text: str
    at: datetime | None = None


class InterviewRow(Strict):
    id: str
    label: str
    summary: str
    question: Turn | None
    answer: Turn | None
    editable: bool
    # Older approved snapshots predate the explicit classification.
    record_status: Literal["recorded", "unrecorded"] | None = None


class InterviewReview(Strict):
    version: int
    status: DraftStatus
    note: str
    summaries: dict[str, str]
    approved_rows: list[InterviewRow] | None = None
    approved_at: datetime | None = None


class Session(Strict):
    id: str
    client_id: str
    state: SessionState
    started_at: datetime | None = None
    ended_at: datetime | None = None
    turns: list[Turn] = []
    # Set when a person asked the questions. Their questions are stored as the AI speaker's turns.
    interviewer: str | None = None


FactValue = int | bool | str | None


class Fact(Strict):
    session_id: str
    domain: DomainId
    item: str
    value: FactValue
    certainty: Certainty
    period: ObservationPeriod
    evidence_turn: int | None
    evidence_quote: str | None


class FactReviewAudit(Strict):
    id: str
    fact_index: int = Field(ge=0)
    original: Fact
    replacement: Fact
    reason: str
    reviewed_at: datetime


class Alert(Strict):
    id: str
    client_id: str
    session_id: str
    severity: Severity
    source: AlertSource
    rule_id: str
    evidence_quotes: list[str] = []
    status: AlertStatus = AlertStatus.NEW


class CallAlert(Strict):
    """An unanswered call has no conversation, so its alert belongs to the call."""

    id: str
    client_id: str
    call_id: str
    session_id: None = None
    severity: Severity
    source: AlertSource
    rule_id: str
    evidence_quotes: list[str] = []
    status: AlertStatus = AlertStatus.NEW


class DraftEvidence(Strict):
    session_id: str
    fact_index: int | None = Field(default=None, ge=0)
    turn_index: int = Field(ge=0)
    quote: str
    turn_text: str
    observed_on: date


class DraftSentence(Strict):
    id: str
    field: DraftField
    text: str
    fact_refs: list[DraftEvidence] = []
    edited: bool = False


class DraftNote(Strict):
    text: str
    fact_refs: list[DraftEvidence] = []


class DraftFollowUp(Strict):
    domain: DomainId
    question: str
    items: list[str]


class DraftContent(Strict):
    sentences: list[DraftSentence]
    inferences: list[DraftNote] = []
    followups: list[DraftFollowUp] = []


class RecordDraft(DraftContent):
    id: str
    client_id: str
    period_start: date
    period_end: date
    status: DraftStatus = DraftStatus.DRAFT
    revision: int = Field(default=1, ge=1)
    created_at: datetime
    updated_at: datetime
    approved_at: datetime | None = None
    generation: int = Field(default=1, ge=1)
    source_record_id: str | None = None
    source_fingerprint: str | None = None
    source_session_ids: list[str] = []


class MeetingDraft(Strict):
    id: str
    record_id: str
    client_id: str
    period_start: date
    period_end: date
    source_revision: int = Field(ge=1)
    status: Literal["draft"] = "draft"
    revision: int = Field(default=1, ge=1)
    created_at: datetime
    updated_at: datetime
    source_outdated: bool = False
    reasons: list[DraftSentence]
    service_review_options: list[str]
    original_service_review_options: list[str] = []
    service_options_edited: bool = False
    staff_notes: str = ""
