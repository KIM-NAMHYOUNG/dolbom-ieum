"""Short-lived, bounded reply preparation. Preparing never changes a conversation."""

from collections import OrderedDict
from dataclasses import dataclass, field
from threading import Event, Lock
from time import monotonic
from typing import Callable


class PreparationConflict(Exception):
    pass


class PreparationBusy(Exception):
    pass


@dataclass
class PreparedReply:
    id: str
    session_id: str
    fingerprint: str
    text: str
    created: float
    actions: list | None = None
    finished: Event = field(default_factory=Event)
    spoken: tuple[tuple[str, str], ...] | None = None


class ReplyPreparations:
    def __init__(self, *, ttl_s: float = 20, max_entries: int = 64, max_running: int = 8,
                 clock: Callable[[], float] = monotonic):
        self.ttl_s, self.max_entries, self.max_running = ttl_s, max_entries, max_running
        self.clock = clock
        self._entries: OrderedDict[str, PreparedReply] = OrderedDict()
        self._running: dict[str, PreparedReply] = {}
        self._lock = Lock()

    def _purge(self):
        now = self.clock()
        for key, job in list(self._entries.items()):
            if now - job.created >= self.ttl_s:
                del self._entries[key]

    def reserve(self, key: str, session_id: str, fingerprint: str, text: str) -> tuple[PreparedReply, bool]:
        with self._lock:
            self._purge()
            previous = self._entries.get(key)
            if previous:
                if (previous.session_id, previous.fingerprint, previous.text) != (session_id, fingerprint, text):
                    raise PreparationConflict("준비한 답변의 기준이 달라졌어요.")
                return previous, False
            if key in self._running:
                raise PreparationConflict("이 준비 번호는 아직 처리 중이에요.")
            # A resumed utterance may supersede one in flight; bound both local and global work.
            if len(self._running) >= self.max_running or sum(
                job.session_id == session_id for job in self._running.values()
            ) >= 2:
                raise PreparationBusy("다음 답변을 준비하고 있어요.")
            while len(self._entries) >= self.max_entries:
                self._entries.popitem(last=False)
            job = PreparedReply(key, session_id, fingerprint, text, self.clock())
            self._entries[key] = job
            self._running[key] = job
            return job, True

    def complete(self, job: PreparedReply, spoken: tuple[tuple[str, str], ...] | None):
        with self._lock:
            job.spoken = spoken
            if self._running.get(job.id) is job:
                self._running.pop(job.id, None)
            job.finished.set()

    def matching(self, key: str | None, session_id: str, fingerprint: str, text: str) -> PreparedReply | None:
        if key is None:
            return None
        with self._lock:
            self._purge()
            job = self._entries.get(key)
            return job if job and (job.session_id, job.fingerprint, job.text) == (session_id, fingerprint, text) else None

    def discard_session(self, session_id: str):
        with self._lock:
            for key, job in list(self._entries.items()):
                if job.session_id == session_id:
                    del self._entries[key]

    def cancel(self, key: str, session_id: str) -> bool:
        with self._lock:
            job = self._entries.get(key)
            if job is None or job.session_id != session_id:
                return False
            del self._entries[key]
            return True
