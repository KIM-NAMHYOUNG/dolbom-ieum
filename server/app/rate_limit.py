from collections import deque
from math import ceil
from threading import Lock
from time import monotonic


class ApiRateLimiter:
    """Bound expensive mutations for the shared demo, independent of caller headers."""

    def __init__(self, per_minute: int, clock=monotonic):
        self.limit = per_minute
        self.clock = clock
        self.requests: deque[float] = deque()
        self.lock = Lock()

    def check(self) -> int:
        if self.limit == 0:
            return 0
        with self.lock:
            now = self.clock()
            while self.requests and self.requests[0] <= now - 60:
                self.requests.popleft()
            if len(self.requests) >= self.limit:
                return max(1, ceil(60 - (now - self.requests[0])))
            self.requests.append(now)
            return 0
