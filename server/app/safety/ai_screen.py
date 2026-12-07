"""A second look by Claude at words the emergency rules did not catch."""

from collections.abc import Callable, Sequence
import logging

from app.io.claude_json import UnusableAnswer, claude_json
from app.io.pseudonymization import Pseudonymizer
from app.io.timed_calls import TimedCalls
from app.safety.emergency import EmergencyHit, Level

NONE = "none"
logger = logging.getLogger(__name__)


def claude_judge(*, categories: Sequence[str], **connection) -> Callable[[str], str | None]:
    choices = [*categories, NONE]
    ask = claude_json(properties={"category": {"type": "string", "enum": choices}}, **connection)

    def judge(text: str) -> str | None:
        category = ask(f"어르신 말: {Pseudonymizer((text,)).redact(text)}")["category"]
        if category not in choices:
            raise UnusableAnswer("category")
        return None if category == NONE else category

    return judge


class AIScreen:
    """Ask the judge within a fixed time. Trouble of any kind counts as no finding."""

    def __init__(self, judge: Callable[[str], str | None], timeout_s: float):
        self._calls = TimedCalls(judge, timeout_s, "ai-screen")
        self.close = self._calls.close

    def __call__(self, text: str) -> EmergencyHit | None:
        try:
            category = self._calls.start(text)()
        except Exception as error:
            logger.warning("AI emergency check skipped: %s %s", type(error).__name__,
                           getattr(error, "status_code", ""))
            return None
        return EmergencyHit(category, Level.AMBIGUOUS, "ai", text) if category else None
