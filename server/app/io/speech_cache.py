from __future__ import annotations

from array import array
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Iterable
from concurrent.futures import Future
from contextlib import closing
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sqlite3
from threading import Lock
from time import monotonic
from typing import TYPE_CHECKING
import wave

if TYPE_CHECKING:
    from app.domain.registry import Registry
    from app.domain.welfare import WelfareCatalog
    from app.safety.emergency import Lexicon
    from app.settings import Settings


def catalog_speech_texts(registry: Registry) -> set[str]:
    """Only trusted catalog questions, including item-specific variants."""
    return {
        question
        for domain in registry.values()
        for question in (*domain.questions, *domain.question_items)
    }


def persistable_speech_texts(registry: Registry, lexicon: Lexicon, welfare: WelfareCatalog) -> set[str]:
    from app.dialogue.machine import Say, SayKind
    from app.dialogue.natural_fastpath import fast_acknowledgment_texts
    from app.dialogue.phrasing import SPOKEN_LEADS, TemplatePhraser

    texts = catalog_speech_texts(registry)
    template = TemplatePhraser(lexicon)
    texts.update(template.phrase(Say(kind), []).text for kind in (
        SayKind.GREETING, SayKind.CLOSING, SayKind.GOODBYE, SayKind.NO_ANSWER_GOODBYE, SayKind.WAIT,
    ))
    texts.update(text for category in lexicon.categories.values() for text in (category.confirm, category.guidance))
    texts.update(tip.spoken for tip in welfare.tips)
    return texts | SPOKEN_LEADS | fast_acknowledgment_texts()


def join_wavs(clips: list[bytes]) -> bytes:
    """Join 16-bit mono clips, keeping a short breath instead of both clips' silence."""
    joined = BytesIO()
    with wave.open(joined, "wb") as output:
        for index, clip in enumerate(clips):
            with wave.open(BytesIO(clip)) as source:
                if source.getnchannels() != 1 or source.getsampwidth() != 2:
                    raise ValueError("Only 16-bit mono clips can be joined")
                if index == 0:
                    output.setparams(source.getparams())
                elif source.getframerate() != output.getframerate():
                    raise ValueError("Clips differ in sample rate")
                samples = array("h", source.readframes(source.getnframes()))
            breath = output.getframerate() // 5
            loud = [place for place in range(0, len(samples), 50) if abs(samples[place]) > 300] or [0]
            start = max(0, loud[0] - breath) if index else 0
            end = loud[-1] + breath if index < len(clips) - 1 else len(samples)
            output.writeframes(samples[start:end].tobytes())
    return joined.getvalue()


class PersistentCatalogAudio:
    """Reusable WAVs for the built-in questions and the installed Korean voice."""

    # Match the model revision in README and the synthesis recipe in tools/local_speech.py.
    voice_version = "supertonic:1.3.1:aafc6e32416a594460b32413efc49d7fe4ce6d46:ko:F3:8:1:wav-v1"
    max_clip_bytes = 2 * 1024 * 1024
    max_total_bytes = 96 * 1024 * 1024

    def __init__(self, path: Path, fixed_texts: set[str]):
        self.path = path
        self.fixed_texts = frozenset(fixed_texts)

    @classmethod
    def for_settings(cls, config: Settings, path: Path, fixed_texts: set[str]) -> PersistentCatalogAudio | None:
        from app.settings import LOCAL_TTS_MODEL, LOCAL_TTS_URL, LOCAL_TTS_VOICE

        if (config.tts_provider != "openai_compat" or config.tts_base_url != LOCAL_TTS_URL
                or config.tts_model != LOCAL_TTS_MODEL or config.tts_voice != LOCAL_TTS_VOICE
                or config.tts_response_format != "wav" or config.tts_speed not in (None, 1)
                or (config.tts_language or "Korean").lower() not in ("korean", "ko")):
            return None
        return cls(path, fixed_texts)

    def parts(self, text: str) -> list[str]:
        """Cut the ready-made sentences off the end, so only new words need synthesis."""
        ready: list[str] = []
        while text not in self.fixed_texts:
            tail = max((fixed for fixed in self.fixed_texts if text.endswith(" " + fixed)), key=len, default=None)
            if tail is None:
                break
            ready.insert(0, tail)
            text = text[:-len(tail) - 1]
        return [text, *ready]

    def _key(self, text: str) -> str:
        return sha256(f"{self.voice_version}\0{text}".encode("utf-8")).hexdigest()

    def get(self, text: str) -> tuple[bytes, str] | None:
        if text not in self.fixed_texts or not self.path.is_file():
            return None
        try:
            with closing(sqlite3.connect(self.path, timeout=0.2)) as db:
                row = db.execute("SELECT wav FROM clips WHERE key = ? AND length(wav) <= ?",
                                 (self._key(text), self.max_clip_bytes)).fetchone()
            if row and self._valid_wav(row[0]):
                return row[0], "audio/wav"
        except (OSError, sqlite3.Error):
            pass  # Live synthesis also works on a read-only or unavailable cache.
        return None

    @staticmethod
    def _valid_wav(data: bytes) -> bool:
        return (isinstance(data, bytes) and len(data) > 44 and data[:4] == b"RIFF" and data[8:12] == b"WAVE"
                and int.from_bytes(data[4:8], "little") + 8 == len(data))

    def put(self, text: str, content: bytes, media_type: str) -> None:
        if (text not in self.fixed_texts or media_type != "audio/wav" or len(content) > self.max_clip_bytes
                or not self._valid_wav(content)):
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
                db.execute("CREATE TABLE IF NOT EXISTS clips (key TEXT PRIMARY KEY, wav BLOB NOT NULL)")
                db.execute("INSERT OR REPLACE INTO clips(key, wav) VALUES (?, ?)", (self._key(text), content))
                db.execute("""
                    DELETE FROM clips WHERE rowid IN (
                        SELECT id FROM (
                            SELECT rowid AS id, SUM(length(wav)) OVER (ORDER BY rowid DESC) AS bytes FROM clips
                        ) WHERE bytes > ?
                    )
                """, (self.max_total_bytes,))
        except (OSError, sqlite3.Error):
            pass


class SpeechCache:
    """Bounded memory cache for catalog text only; never stores personal utterances."""

    def __init__(self, fixed_texts: set[str], max_bytes: int = 4 * 1024 * 1024,
                 persistent: PersistentCatalogAudio | None = None):
        self.fixed_texts = frozenset(fixed_texts)
        self.max_bytes = max_bytes
        self._entries: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
        self._bytes = 0
        self._lock = Lock()
        self._persistent = persistent
        self._pending: dict[str, Future[tuple[bytes, str]]] = {}

    def get(self, text: str) -> tuple[bytes, str] | None:
        with self._lock:
            found = self._entries.get(text)
            if found is not None:
                self._entries.move_to_end(text)
                return found
        if self._persistent is not None:
            found = self._persistent.get(text)
            if found is not None:
                self.put(text, *found)
        return found

    def get_or_generate(self, text: str, synthesize: Callable[[str], tuple[bytes, str]]) -> tuple[bytes, str]:
        if self._persistent is not None and len(parts := self._persistent.parts(text)) > 1:
            return join_wavs([self.get_or_generate(part, synthesize)[0] for part in parts]), "audio/wav"
        # Playback often asks while the prepared reply is still being synthesized, so they share one run.
        with self._lock:
            pending = self._pending.get(text)
            if pending is None:
                pending = self._pending[text] = Future()
                owner = True
            else:
                owner = False
        if not owner:
            return pending.result()
        try:
            result = self.get(text)
            if result is None:
                result = synthesize(text)
                self.put(text, *result)
                if self._persistent is not None:
                    self._persistent.put(text, *result)
            pending.set_result(result)
            return result
        except BaseException as error:
            pending.set_exception(error)
            raise
        finally:
            with self._lock:
                self._pending.pop(text)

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
