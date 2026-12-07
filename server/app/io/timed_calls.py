"""One background request per question, shared by everyone who asks it, with a limit on the wait."""

from collections import OrderedDict
from collections.abc import Callable, Hashable
from concurrent.futures import Future, ThreadPoolExecutor
from threading import Lock
from time import monotonic

MAX_REMEMBERED = 64


class TimedCalls[K: Hashable, V]:
    def __init__(self, work: Callable[[K], V], timeout_s: float, name: str):
        self._work = work
        self._timeout_s = timeout_s
        self._calls: OrderedDict[K, Future[V]] = OrderedDict()
        self._lock = Lock()
        self._pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix=name)

    def start(self, key: K) -> Callable[[], V]:
        """Begin now. The returned function waits for what is left of the time limit."""
        # A prepared reply and the final reply carry the same words, so they share one request.
        with self._lock:
            call = self._calls.pop(key, None)
            if call is None or (call.done() and call.exception() is not None):
                call = self._pool.submit(self._work, key)
            self._calls[key] = call
            if len(self._calls) > MAX_REMEMBERED:
                self._calls.popitem(last=False)
        deadline = monotonic() + self._timeout_s
        return lambda: call.result(max(0, deadline - monotonic()))

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)
