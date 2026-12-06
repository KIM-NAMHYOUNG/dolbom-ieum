import asyncio
import sys
from io import BytesIO
from types import SimpleNamespace

import pytest
from starlette.datastructures import UploadFile
from starlette.requests import Request

from tools import local_speech


@pytest.mark.parametrize("logprob,no_speech,temperature,masked,expected_review", [
    (-0.3, 0.05, 0.0, False, False),
    (-0.72, 0.05, 0.0, False, True),
    (-0.3, 0.65, 0.0, False, True),
    (-0.3, 0.05, 0.4, False, True),
    (-0.3, 0.05, 0.0, True, True),
])
def test_inference_balances_decoded_audio_and_reports_uncertainty(
    monkeypatch, logprob, no_speech, temperature, masked, expected_review
):
    samples = object()
    events = []

    def decode(source):
        events.append(source.read())
        return samples

    def transcribe(audio, **options):
        events.append((audio, options))
        return [SimpleNamespace(text=part, avg_logprob=logprob, no_speech_prob=no_speech, temperature=temperature)
                for part in (" 요즘 숙일 때", " 너무 힘들어")], None

    def balance(audio):
        events.append(audio)
        return masked

    monkeypatch.setitem(sys.modules, "faster_whisper.audio", SimpleNamespace(decode_audio=decode))
    monkeypatch.setattr(local_speech, "balance_quiet_onset", balance)
    app = local_speech.create_app("stt", "fixture")
    app.state.engine = SimpleNamespace(transcribe=transcribe)
    endpoint = next(route.endpoint for route in app.routes if route.path == "/inference")
    result = endpoint(Request({"type": "http", "app": app}), UploadFile(BytesIO(b"test audio")))
    assert result == {"text": "요즘 숙일 때 너무 힘들어", "needs_review": expected_review}
    assert events == [b"test audio", samples, (samples, {
        "language": "ko", "task": "transcribe", "beam_size": 3,
        "vad_filter": True, "condition_on_previous_text": False,
    })]


def test_quiet_onset_balancing_preserves_suffix_and_ignores_room_noise():
    np = pytest.importorskip("numpy")  # installed with the optional speech provider
    rate = 16_000
    tone = np.sin(2 * np.pi * 220 * np.arange(rate) / rate).astype("float32")
    loud = tone * 0.2
    background = np.random.default_rng(143).normal(0, 0.002, rate).astype("float32")
    soft = tone * 0.006
    soft[rate // 3:rate // 2] = 0.0
    samples = np.concatenate([soft, loud, np.zeros_like(tone)])
    assert local_speech.balance_quiet_onset(samples) is False
    assert np.max(np.abs(samples[:rate // 4])) > 3 * np.max(np.abs(soft))
    assert np.array_equal(samples[rate:], np.concatenate([loud, np.zeros_like(tone)]))
    for control in (background, loud, np.zeros_like(tone), np.concatenate([background, loud, background])):
        original = control.copy()
        assert local_speech.balance_quiet_onset(control) is False
        assert np.array_equal(control, original)
    # Moderately modulated syllables just above room noise can be lost before a loud word.
    faint = tone * 0.004
    faint[rate // 3:rate // 2] = 0
    noisy_onset = np.concatenate([faint + background, loud, background])
    assert local_speech.balance_quiet_onset(noisy_onset) is True


@pytest.fixture
def inline_startup(monkeypatch):
    async def run(function, *args):
        return function(*args)

    monkeypatch.setattr(local_speech, "run_in_threadpool", run)


@pytest.fixture
def whisper_dependencies(monkeypatch, tmp_path):
    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    events = []

    class Model:
        def __init__(self, path, *, device, compute_type):
            events.append(("load", path, device, compute_type))
            self.model = SimpleNamespace(device=device, compute_type=compute_type)

        def transcribe(self, audio, **options):
            events.append(("warm", audio, options))

            def segments():
                events.append(("inference",))
                yield SimpleNamespace(text="")

            return segments(), None

    def cached_model(model, **options):
        events.append(("cache", model, options))
        return str(tmp_path)

    ctranslate2 = SimpleNamespace(
        get_cuda_device_count=lambda: 1,
        get_supported_compute_types=lambda device: {"float16", "int8", "float32"},
    )
    monkeypatch.setitem(sys.modules, "ctranslate2", ctranslate2)
    monkeypatch.setitem(sys.modules, "numpy", SimpleNamespace(zeros=lambda size, dtype: ("silence", size, dtype), float32="float32"))
    monkeypatch.setitem(sys.modules, "faster_whisper", SimpleNamespace(WhisperModel=Model))
    monkeypatch.setitem(sys.modules, "faster_whisper.utils", SimpleNamespace(download_model=cached_model))
    monkeypatch.setitem(sys.modules, "faster_whisper.vad", SimpleNamespace(
        get_speech_timestamps=lambda audio: events.append(("vad", audio))))
    return tmp_path, events, ctranslate2


@pytest.mark.parametrize("device, compute_type, resolved_device, resolved_compute", [
    ("cpu", "auto", "cpu", "int8"),
    ("cuda", "auto", "cuda", "float16"),
    ("auto", "int8", "cuda", "int8"),
])
def test_selected_stt_device_is_warmed_before_return(whisper_dependencies, device, compute_type, resolved_device, resolved_compute):
    snapshot, events, _ = whisper_dependencies
    engine = local_speech.load_whisper(str(snapshot), False, device, compute_type)
    assert events[0] == ("load", str(snapshot), resolved_device, resolved_compute)
    assert events[1] == ("warm", ("silence", 4000, "float32"), {
        "language": "ko", "task": "transcribe", "beam_size": 1,
        "vad_filter": False, "condition_on_previous_text": False, "max_new_tokens": 1,
    })
    assert events[2] == ("inference",)
    assert events[3] == ("vad", ("silence", 4000, "float32"))
    assert engine.model.device == resolved_device
    assert engine.model.compute_type == resolved_compute


def test_auto_without_gpu_selects_visible_cpu(whisper_dependencies):
    snapshot, _, ctranslate2 = whisper_dependencies
    ctranslate2.get_cuda_device_count = lambda: 0
    engine = local_speech.load_whisper(str(snapshot), False, "auto")
    assert (engine.model.device, engine.model.compute_type) == ("cpu", "int8")


def test_explicit_cuda_and_unsupported_precision_fail_before_loading(whisper_dependencies):
    snapshot, events, ctranslate2 = whisper_dependencies
    ctranslate2.get_cuda_device_count = lambda: 0
    with pytest.raises(RuntimeError, match="Select --stt-device cpu explicitly"):
        local_speech.load_whisper(str(snapshot), False, "cuda")
    with pytest.raises(RuntimeError, match="not supported"):
        local_speech.load_whisper(str(snapshot), False, "cpu", "float64")
    assert events == []


def test_local_only_snapshot_needs_tokenizer(whisper_dependencies):
    snapshot, events, _ = whisper_dependencies
    local_speech.load_whisper("small", False)
    assert events[0] == ("cache", "small", {"local_files_only": True})
    (snapshot / "tokenizer.json").unlink()
    events.clear()
    with pytest.raises(RuntimeError, match="tokenizer.json"):
        local_speech.load_whisper(str(snapshot), False)
    assert events == []


def test_inference_initialization_failure_prevents_startup(monkeypatch, whisper_dependencies, inline_startup):
    snapshot, _, _ = whisper_dependencies

    class BrokenModel:
        def __init__(self, *args, **kwargs):
            pass

        def transcribe(self, *args, **kwargs):
            def segments():
                raise RuntimeError("CUDA fixture initialization failed")
                yield

            return segments(), None

    monkeypatch.setitem(sys.modules, "faster_whisper", SimpleNamespace(WhisperModel=BrokenModel))
    app = local_speech.create_app("stt", str(snapshot), stt_device="cuda")

    async def startup():
        async with app.router.lifespan_context(app):
            pytest.fail("Server must not be ready after failed inference warm-up")

    with pytest.raises(RuntimeError, match="initialization failed"):
        asyncio.run(startup())


def test_failed_vad_warmup_prevents_readiness(monkeypatch, whisper_dependencies, inline_startup):
    snapshot, _, _ = whisper_dependencies

    def unavailable(_audio):
        raise RuntimeError("VAD initialization failed")

    monkeypatch.setattr(sys.modules["faster_whisper.vad"], "get_speech_timestamps", unavailable)
    app = local_speech.create_app("stt", str(snapshot))

    async def startup():
        async with app.router.lifespan_context(app):
            pytest.fail("Server must not be ready before speech detection works")

    with pytest.raises(RuntimeError, match="VAD initialization failed"):
        asyncio.run(startup())


@pytest.mark.parametrize("served_model, expected_name", [(None, "fixture"), ("large-v3", "large-v3")])
def test_health_reports_loaded_model_device_and_precision(monkeypatch, inline_startup, served_model, expected_name):
    engine = SimpleNamespace(model=SimpleNamespace(device="cuda", compute_type="float16"))
    received = []

    def load(*args):
        received.append(args)
        return engine

    monkeypatch.setattr(local_speech, "load_whisper", load)
    app = local_speech.create_app("stt", "fixture", stt_device="cuda", stt_compute_type="float16",
                                  served_model=served_model)
    health = next(route.endpoint for route in app.routes if route.path == "/health")

    async def startup():
        async with app.router.lifespan_context(app):
            return health(Request({"type": "http", "app": app}))

    assert asyncio.run(startup()) == {
        "status": "ok", "service": "stt", "model": expected_name, "device": "cuda", "compute_type": "float16",
    }
    assert received == [("fixture", False, "cuda", "float16")]


def test_cli_passes_explicit_stt_settings_without_starting_server(monkeypatch):
    received = []
    monkeypatch.setattr(sys, "argv", ["local_speech.py", "stt", "--port", "8179", "--stt-device", "cuda",
                                     "--stt-compute-type", "int8_float16"])
    monkeypatch.setattr(local_speech.uvicorn, "run", lambda app, **kwargs: received.append((app, kwargs)))
    app_factory = local_speech.create_app

    def create(*args, **kwargs):
        received.append((args, kwargs))
        return app_factory(*args, **kwargs)

    monkeypatch.setattr(local_speech, "create_app", create)
    local_speech.main()
    assert received[0][0] == ("stt", "small")
    assert received[0][1]["stt_device"] == "cuda"
    assert received[0][1]["stt_compute_type"] == "int8_float16"
    assert received[1][1] == {"host": "127.0.0.1", "port": 8179}
