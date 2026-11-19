from __future__ import annotations

from collections import OrderedDict
from collections.abc import Awaitable, Callable, Iterable
from threading import Lock
from time import monotonic
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.domain.registry import Registry


def catalog_speech_texts(registry: Registry) -> set[str]:
    """Only trusted catalog questions, including item-specific variants."""
    return {
        question
        for domain in registry.values()
        for question in (*domain.questions, *domain.question_items)
    }


class SpeechCache:
    """Bounded memory cache for catalog text only; never stores personal utterances."""

    def __init__(self, fixed_texts: set[str], max_bytes: int = 4 * 1024 * 1024):
        self.fixed_texts = frozenset(fixed_texts)
        self.max_bytes = max_bytes
        self._entries: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
        self._bytes = 0
        self._lock = Lock()

    def get(self, text: str) -> tuple[bytes, str] | None:
        with self._lock:
            found = self._entries.get(text)
            if found is not None:
                self._entries.move_to_end(text)
            return found

    def put(self, text: str, content: bytes, media_type: str) -> None:
        if text not in self.fixed_texts or not content or len(content) > self.max_bytes:
            return
        with self._lock:
            previous = self._entries.pop(text, None)
            if previous is not None:
                self._bytes -= len(previous[0])
            self._entries[text] = (content, media_type)
            self._bytes += len(content)
            while self._bytes > self.max_bytes:
                _, (evicted, _) = self._entries.popitem(last=False)
                self._bytes -= len(evicted)


async def warm_selected_speech(
    cache: SpeechCache,
    texts: Iterable[str],
    synthesize: Callable[[str], Awaitable[tuple[bytes, str]]],
    *,
    limit: int = 3,
) -> int:
    """Best-effort sequential warming, never forwarding noncatalog text.

    The caller selects questions and schedules/cancels the work. Failures are
    optional cache misses; task cancellation must still propagate.
    """
    if limit <= 0:
        return 0
    seen: set[str] = set()
    attempted = 0
    warmed = 0
    for text in texts:
        if text not in cache.fixed_texts or text in seen:
            continue
        seen.add(text)
        if cache.get(text) is not None:
            continue
        attempted += 1
        try:
            content, media_type = await synthesize(text)
        except Exception:
            # Prefetching must not make the check-in unavailable.
            pass
        else:
            cache.put(text, content, media_type)
            warmed += cache.get(text) is not None
        if attempted >= limit:
            break
    return warmed


class EphemeralSpeechCache:
    """Private prepared-reply audio, separate from the catalog cache.

    Only the internal reply preparation job may call put_prepared. Public
    synthesis requests must never populate this cache. A job token and exact
    utterance must both match; reads do not extend the 20-second lifetime.
    Audio stays in bounded process memory and is never written to disk.
    """

    def __init__(
        self,
        *,
        max_bytes: int = 2 * 1024 * 1024,
        ttl_seconds: float = 20.0,
        clock: Callable[[], float] = monotonic,
    ):
        if not 0 < max_bytes <= 2 * 1024 * 1024:
            raise ValueError("Prepared speech cache must be at most 2 MiB")
        if not 0 < ttl_seconds <= 20.0:
            raise ValueError("Prepared speech lifetime must be at most 20 seconds")
        self.max_bytes = max_bytes
        self.ttl_seconds = ttl_seconds
        self._clock = clock
        self._entries: OrderedDict[tuple[str, str], tuple[bytes, str, float]] = OrderedDict()
        self._bytes = 0
        self._lock = Lock()

    def _prune(self, now: float) -> None:
        # LRU order and expiration order can differ after reads.
        for key, (content, _, expires) in list(self._entries.items()):
            if expires <= now:
                del self._entries[key]
                self._bytes -= len(content)

    def get_prepared(self, job_token: str, text: str) -> tuple[bytes, str] | None:
        with self._lock:
            self._prune(self._clock())
            key = (job_token, text)
            found = self._entries.get(key)
            if found is None:
                return None
            self._entries.move_to_end(key)
            return found[0], found[1]

    def put_prepared(self, job_token: str, text: str, content: bytes, media_type: str) -> None:
        # Tokens are generated internally; explicit bounds also cap key overhead.
        if (not job_token or len(job_token) > 128 or not text or len(text) > 300
                or not content or len(content) > self.max_bytes
                or media_type not in {"audio/mpeg", "audio/wav"}):
            return
        with self._lock:
            now = self._clock()
            self._prune(now)
            key = (job_token, text)
            previous = self._entries.pop(key, None)
            if previous is not None:
                self._bytes -= len(previous[0])
            self._entries[key] = (bytes(content), media_type, now + self.ttl_seconds)
            self._bytes += len(content)
            while self._bytes > self.max_bytes or len(self._entries) > 16:
                _, (evicted, _, _) = self._entries.popitem(last=False)
                self._bytes -= len(evicted)

    def discard(self, job_token: str) -> None:
        """Drop every utterance for a cancelled or consumed preparation job."""
        with self._lock:
            for key in list(self._entries):
                if key[0] == job_token:
                    content, _, _ = self._entries.pop(key)
                    self._bytes -= len(content)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
            self._bytes = 0
