"""Claude reads how the person took the question. The reply is fixed wording, apart from one short echo."""

from collections.abc import Callable
import logging
import re

from app.dialogue.machine import Heard, Reading
from app.dialogue.natural_fastpath import fast_acknowledgment
from app.dialogue.phrasing import speakable_acknowledgment
from app.domain.answers import conversation_intent, is_instruction_answer
from app.domain.models import Speaker, Turn
from app.domain.registry import Registry
from app.io.claude_json import claude_json
from app.io.pseudonymization import Pseudonymizer
from app.io.timed_calls import TimedCalls
from app.safety.output_guard import OutputGuard

logger = logging.getLogger(__name__)
_UNKIND = re.compile("늙|죽|나이|연세|당연")  # Fine to say about oneself, unkind to hear back.


def claude_reader(*, guard: OutputGuard, **connection) -> Callable[[tuple[str, str]], Reading]:
    ask = claude_json(properties={
        "heard": {"type": "string", "enum": list(Heard)}, "echo": {"type": "string"},
    }, **connection)

    def read(heard_words: tuple[str, str]) -> Reading:
        question, text = heard_words
        private = Pseudonymizer((text,))
        answer = ask(f"질문: {question}\n어르신 말: {private.redact(text)}")
        heard = Heard(answer["heard"])
        echo = re.split(r"[.!](?:\s|$)", answer["echo"].strip())[0] + "."
        usable = (heard in (Heard.ANSWER, Heard.OFF_TOPIC) and speakable_acknowledgment(echo) and not _UNKIND.search(echo)
                  and not guard.violation(echo) and not private.unsafe_dialogue(echo))
        return Reading(heard, echo if usable else "")

    return read


class Listener:
    """Read one reply within a fixed time. Trouble of any kind counts as a plain answer."""

    def __init__(self, read: Callable[[tuple[str, str]], Reading], timeout_s: float, registry: Registry):
        self._calls = TimedCalls(read, timeout_s, "listener")
        self._registry = registry
        self.close = self._calls.close

    def start(self, question: str | None, turns: list[Turn], text: str) -> Callable[[], Reading]:
        """`question` is None for the greeting and the closing, which are read from the last turn."""
        if conversation_intent(text) is not None or is_instruction_answer(text):
            return Reading
        said = Turn(index=len(turns), speaker=Speaker.ELDER, text=text)
        if (echo := fast_acknowledgment([*turns, said], self._registry)) is not None:
            return lambda: Reading(Heard.ANSWER, echo)
        result = self._calls.start((question or turns[-1].text, text))

        def wait() -> Reading:
            try:
                return result()
            except Exception as error:
                logger.warning("Reading of a reply skipped: %s %s", type(error).__name__,
                               getattr(error, "status_code", ""))
                return Reading()

        return wait
