from array import array
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from io import BytesIO
from itertools import groupby
from pathlib import Path
from threading import Event
import sqlite3
import wave

import pytest

from app.domain.registry import load_registry
from app.domain.welfare import WelfareCatalog
from app.io.speech_cache import PersistentCatalogAudio, SpeechCache, persistable_speech_texts
from app.safety.emergency import Lexicon
from app.settings import LOCAL_TTS_MODEL, LOCAL_TTS_URL, LOCAL_TTS_VOICE, Settings


def wav():
    with BytesIO() as stream:
        with wave.open(stream, "wb") as output:
            output.setparams((1, 2, 44100, 0, "NONE", ""))
            output.writeframes(b"\x20\x00" * 500)
        return stream.getvalue()


def test_only_builtin_text_and_matching_voice_survive_a_restart(tmp_path):
    data = Path(__file__).resolve().parents[2] / "data"
    fixed = persistable_speech_texts(load_registry(data / "domains.yaml"), Lexicon.load(data / "safety/lexicon.yaml"),
                                     WelfareCatalog.load(data / "welfare.yaml"))
    question = "받으시는 서비스는 마음에 드세요?"
    assert question in fixed
    config = Settings(dev_no_auth=True, tts_provider="openai_compat", tts_base_url=LOCAL_TTS_URL,
                      tts_model=LOCAL_TTS_MODEL, tts_voice=LOCAL_TTS_VOICE)
    path = tmp_path / "catalog.sqlite3"
    disk = PersistentCatalogAudio.for_settings(config, path, fixed)
    assert disk is not None
    recording = wav(), "audio/wav"
    sample = "개인적인 면담 답변 예시"
    disk.put(sample, *recording)
    disk.put(question, recording[0][:-1], recording[1])
    assert not path.exists()
    assert SpeechCache(fixed, persistent=disk).get_or_generate(question, lambda _: recording) == recording
    reopened = PersistentCatalogAudio.for_settings(replace(config, tts_speed=1.0, tts_instructions=None), path, fixed)
    assert reopened is not None
    cache = SpeechCache(fixed, persistent=reopened)
    assert cache.get_or_generate(question, lambda _: pytest.fail("synthesized again")) == recording
    assert cache.get(sample) is None
    assert PersistentCatalogAudio.for_settings(replace(config, tts_voice="F2"), path, fixed) is None
    assert PersistentCatalogAudio.for_settings(replace(config, tts_base_url="http://localhost:8001/v1"), path, fixed) is None


def test_disk_cache_reclaims_space_for_new_clips(tmp_path):
    disk = PersistentCatalogAudio(tmp_path / "clips.db", {"첫째", "둘째", "셋째"})
    content = wav()
    disk.max_total_bytes = len(content) * 2
    for text in ("첫째", "둘째", "셋째"):
        disk.put(text, content, "audio/wav")
    assert disk.get("첫째") is None
    assert disk.get("둘째") == disk.get("셋째") == (content, "audio/wav")
    with sqlite3.connect(disk.path) as db:
        assert db.execute("SELECT sum(length(wav)) FROM clips").fetchone()[0] <= disk.max_total_bytes


def test_catalog_warming_and_playback_share_a_render_and_can_retry_failure():
    cache = SpeechCache({"질문"})
    started, release = Event(), Event()
    calls = []

    def generate(text):
        calls.append(text)
        started.set()
        assert release.wait(3)
        return wav(), "audio/wav"

    def unavailable(_):
        raise OSError("unavailable")

    with pytest.raises(OSError):
        cache.get_or_generate("질문", unavailable)
    with ThreadPoolExecutor(max_workers=2) as pool:
        warm = pool.submit(cache.get_or_generate, "질문", generate)
        assert started.wait(3)
        speak = pool.submit(cache.get_or_generate, "질문", generate)
        release.set()
        assert warm.result() == speak.result()
    assert calls == ["질문"]


def test_new_words_are_synthesized_alone_and_joined_to_the_ready_question(tmp_path):
    def clip(level, count):
        content = BytesIO()
        with wave.open(content, "wb") as output:
            output.setparams((1, 2, 1000, 0, "NONE", "not compressed"))
            output.writeframes(array("h", [0] * 500 + [level] * count + [0] * 500).tobytes())
        return content.getvalue()

    clips = {"손주가 다녀갔군요.": clip(1000, 100), "한 번만 더 여쭐게요.": clip(2000, 100), "잘 주무셨어요?": clip(3000, 100)}
    ready = {"한 번만 더 여쭐게요.", "잘 주무셨어요?"}
    cache = SpeechCache(ready, persistent=PersistentCatalogAudio(tmp_path / "clips.sqlite3", ready))
    asked = []

    def synthesize(text):
        asked.append(text)
        return clips[text], "audio/wav"

    for text in sorted(ready):
        cache.get_or_generate(text, synthesize)
    asked.clear()
    audio, media_type = cache.get_or_generate("손주가 다녀갔군요. 한 번만 더 여쭐게요. 잘 주무셨어요?", synthesize)
    assert (asked, media_type) == (["손주가 다녀갔군요."], "audio/wav")
    with wave.open(BytesIO(audio)) as source:
        samples = array("h", source.readframes(source.getnframes()))
    assert [level for level, _ in groupby(samples) if level] == [1000, 2000, 3000]
    pauses = [len(list(run)) for level, run in groupby(samples) if not level]
    assert pauses[0] == pauses[-1] == 500 and all(300 <= pause <= 450 for pause in pauses[1:-1])
