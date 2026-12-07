"""A second look by Claude at words the emergency rules did not catch."""

from collections import OrderedDict
from collections.abc import Callable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
import json
import logging
from threading import Lock

from anthropic import Anthropic

from app.io.pseudonymization import Pseudonymizer
from app.safety.emergency import EmergencyHit, Level

NONE = "none"
MAX_REMEMBERED = 64
logger = logging.getLogger(__name__)


class UnusableAnswer(Exception):
    pass


def claude_judge(*, api_key: str, base_url: str, model: str, prompt: str, categories: Sequence[str],
                 timeout_s: float) -> Callable[[str], str | None]:
    client = Anthropic(api_key=api_key, base_url=base_url, timeout=timeout_s, max_retries=0)
    choices = [*categories, NONE]
    schema = {"type": "object", "additionalProperties": False, "required": ["category"],
              "properties": {"category": {"type": "string", "enum": choices}}}

    def judge(text: str) -> str | None:
        response = client.messages.create(
            model=model, max_tokens=2000, system=prompt,
            messages=[{"role": "user", "content": f"어르신 말: {Pseudonymizer((text,)).redact(text)}"}],
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": schema}},
        )
        if response.stop_reason != "end_turn":
            raise UnusableAnswer(response.stop_reason)
        category = json.loads(next(block.text for block in response.content if block.type == "text"))["category"]
        if category not in choices:
            raise UnusableAnswer("category")
        return None if category == NONE else category

    return judge


class AIScreen:
    """Ask the judge within a fixed time. Trouble of any kind counts as no finding."""

    def __init__(self, judge: Callable[[str], str | None], timeout_s: float):
        self._judge = judge
        self._timeout_s = timeout_s
        self._calls: OrderedDict[str, Future[str | None]] = OrderedDict()
        self._lock = Lock()
        self._pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="ai-screen")

    def _call(self, text: str) -> Future[str | None]:
        # A prepared reply and the final reply carry the same words, so they share one request.
        with self._lock:
            call = self._calls.pop(text, None)
            if call is None or (call.done() and call.exception() is not None):
                call = self._pool.submit(self._judge, text)
            self._calls[text] = call
            if len(self._calls) > MAX_REMEMBERED:
                self._calls.popitem(last=False)
            return call

    def __call__(self, text: str) -> EmergencyHit | None:
        try:
            category = self._call(text).result(self._timeout_s)
        except Exception as error:
            logger.warning("AI emergency check skipped: %s %s", type(error).__name__,
                           getattr(error, "status_code", ""))
            return None
        return EmergencyHit(category, Level.AMBIGUOUS, "ai", text) if category else None

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)
