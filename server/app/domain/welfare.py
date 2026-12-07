"""One welfare service a day in plain words. Staff check whether the person qualifies."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from pydantic import Field, model_validator
import yaml

from app.domain.answers import conversation_intent, offer_answer
from app.domain.models import DomainId, Speaker, Strict, SupportPlan

if TYPE_CHECKING:
    from app.store import SessionRecord

MAX_SPOKEN = 200


class WelfareTip(Strict):
    id: str
    name: str
    say: str
    who: str
    cost: str
    contact: str
    page: int
    domains: list[DomainId] = []
    alone: bool = False
    covered_by: list[str] = []

    @property
    def spoken(self) -> str:
        return f"복지 소식 하나 알려 드릴게요. {self.say} 담당 선생님께 알아봐 달라고 남겨 드릴까요?"


class WelfareCatalog(Strict):
    source: str
    url: str
    tips: list[WelfareTip] = Field(min_length=1)

    @model_validator(mode="after")
    def check(self):
        if len({tip.id for tip in self.tips}) != len(self.tips):
            raise ValueError("Duplicate welfare tip id")
        if long := [tip.id for tip in self.tips if len(tip.spoken) > MAX_SPOKEN]:
            raise ValueError(f"Welfare tips too long to say: {long}")
        return self

    @classmethod
    def load(cls, path: Path) -> WelfareCatalog:
        return cls.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))

    def get(self, tip_id: str | None) -> WelfareTip | None:
        return next((tip for tip in self.tips if tip.id == tip_id), None)

    def fitting(self, plan: SupportPlan) -> list[WelfareTip]:
        received = {service.kind for service in plan.services}
        return [tip for tip in self.tips
                if not received & set(tip.covered_by) and (not tip.alone or "혼자" in plan.client.living)]

    def for_day(self, plan: SupportPlan, day: date, told: Sequence[tuple[date, str]]) -> WelfareTip | None:
        """Pick one tip for the day. `told` lists earlier tips, oldest first."""
        today = next((tip_id for told_on, tip_id in reversed(told) if told_on == day), None)
        if tip := self.get(today):
            return tip
        fitting = self.fitting(plan)
        recent = {tip_id for _, tip_id in told[max(0, len(told) - len(fitting) // 2):]}
        fresh = [tip for tip in fitting if tip.id not in recent]
        choices = [tip for tip in fresh if set(tip.domains) & set(plan.focus_domains)] or fresh
        return choices[day.toordinal() % len(choices)] if choices else None


class WelfareOffer(Strict):
    session_id: str
    client_id: str
    tip_id: str
    tip: WelfareTip | None  # None once the tip leaves the catalog.
    offered_at: datetime | None
    reply: str | None
    reply_turn: int | None
    answer: Literal["yes", "no", "unclear"] | None
    handled_at: datetime | None


def offer_in(record: SessionRecord, catalog: WelfareCatalog) -> WelfareOffer | None:
    """Read the tip and the reply back from the conversation itself."""
    item = next((item for item in record.agenda if item.welfare_id), None)
    turns = record.session.turns
    start = next((turn for turn in turns if item and turn.speaker == Speaker.AI and item.question in turn.text), None)
    if item is None or start is None:
        return None
    reply = next((turn for turn in turns[start.index + 1:]
                  if turn.speaker == Speaker.ELDER and conversation_intent(turn.text) is None), None)
    return WelfareOffer(
        session_id=record.session.id, client_id=record.session.client_id, tip_id=item.welfare_id,
        tip=catalog.get(item.welfare_id), offered_at=start.at, reply=reply.text if reply else None,
        reply_turn=reply.index if reply else None,
        answer=offer_answer(reply.text) if reply else None, handled_at=record.welfare_handled_at,
    )
