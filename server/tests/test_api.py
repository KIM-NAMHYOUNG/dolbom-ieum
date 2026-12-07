import io
import wave

import httpx
import pytest
from fastapi.testclient import TestClient

from app.io import stt, tts
from app.main import create_app
from app.settings import DEFAULT_TTS_MODEL, LOCAL_STT_URL, LOCAL_TTS_URL, Settings

AUTH = ("any-username", "test-passcode")


@pytest.fixture
def client():
    with TestClient(create_app(Settings(demo_passcode="test-passcode", max_audio_bytes=16))) as test_client:
        yield test_client


def test_health_is_public(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "stt": "fake", "tts": "fake", "llm": "none", "emergency_ai": "none",
                               "listen_ai": "none"}


@pytest.mark.parametrize("audio_format,mode", [("wav", "buffered"), ("mp3", "stream")])
def test_client_list_announces_playback_before_first_question(audio_format, mode):
    config = Settings(dev_no_auth=True, tts_provider="openai_compat", tts_base_url="http://localhost:8099/v1",
                      tts_response_format=audio_format)
    with TestClient(create_app(config)) as client:
        response = client.get("/api/clients")
        assert response.status_code == 200
        assert response.headers["X-TTS-Playback"] == mode


def test_transcribe_requires_auth(client):
    response = client.post("/api/voice/transcribe", files={"audio": ("voice.webm", b"voice")})
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == 'Basic realm="DolbomIeum"'


@pytest.mark.parametrize("path", ["/api/voice/transcribe", "/api/voice/speak", "/", "/docs", "/openapi.json"])
def test_all_other_routes_require_correct_password(client, path):
    response = client.get(path, auth=("any-username", "wrong-passcode"))
    assert response.status_code == 401


def test_fake_transcribe(client):
    response = client.post(
        "/api/voice/transcribe", auth=AUTH, files={"audio": ("voice.webm", b"voice", "audio/webm")}
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["text"] == "테스트 음성입니다"
    assert payload["provider"] == "fake"
    assert isinstance(payload["ms"], int) and payload["ms"] >= 0


def test_fake_speak_is_silent_wav(client):
    response = client.post("/api/voice/speak", auth=AUTH, json={"text": "안녕하세요"})
    assert response.status_code == 200
    assert response.content[:4] == b"RIFF"
    assert response.headers["content-type"] == "audio/wav"
    assert response.headers["x-provider"] == "fake"
    assert int(response.headers["x-elapsed-ms"]) >= 0
    with wave.open(io.BytesIO(response.content), "rb") as audio:
        assert (audio.getnchannels(), audio.getframerate(), audio.getnframes(), audio.getsampwidth()) == (
            1, 16000, 4800, 2
        )
        assert audio.readframes(4800) == b"\x00\x00" * 4800


def test_audio_limit(client):
    response = client.post(
        "/api/voice/transcribe", auth=AUTH, files={"audio": ("voice.webm", b"a" * 17)}
    )
    assert response.status_code == 413


def test_audio_at_limit_is_accepted(client):
    response = client.post(
        "/api/voice/transcribe", auth=AUTH, files={"audio": ("voice.webm", b"a" * 16)}
    )
    assert response.status_code == 200
    assert response.json()["text"] == "테스트 음성입니다"


def test_empty_audio(client):
    response = client.post("/api/voice/transcribe", auth=AUTH, files={"audio": ("voice.webm", b"")})
    assert response.status_code == 400


@pytest.mark.parametrize("body", [{"text": "가" * 301}, {"text": ""}, {"text": 123}, {}])
def test_invalid_speech_text(client, body):
    response = client.post("/api/voice/speak", auth=AUTH, json=body)
    assert response.status_code == 422


def test_speech_text_at_limit(client):
    response = client.post("/api/voice/speak", auth=AUTH, json={"text": "가" * 300})
    assert response.status_code == 200
    assert response.content[:4] == b"RIFF"


def test_missing_passcode_refuses_startup(monkeypatch):
    monkeypatch.delenv("DEMO_PASSCODE", raising=False)
    monkeypatch.delenv("DEV_NO_AUTH", raising=False)
    with pytest.raises(ValueError, match="DEMO_PASSCODE is required unless DEV_NO_AUTH=1"):
        with TestClient(create_app()):
            pass


def test_dev_no_auth_uses_environment_once(monkeypatch, tmp_path):
    monkeypatch.setenv("DEV_NO_AUTH", "1")
    monkeypatch.setenv("STT_PROVIDER", "fake")
    monkeypatch.setenv("TTS_PROVIDER", "fake")
    monkeypatch.setenv("DRAFT_DB_PATH", str(tmp_path / "drafts.db"))
    monkeypatch.setenv("SESSION_DB_PATH", str(tmp_path / "sessions.db"))
    with TestClient(create_app()) as client:
        monkeypatch.setenv("STT_PROVIDER", "unknown")
        response = client.post("/api/voice/transcribe", files={"audio": ("voice.webm", b"voice")})
        assert response.status_code == 200
        assert response.json()["provider"] == "fake"


def test_voice_defaults_use_local_korean_speech(monkeypatch):
    for key in ("STT_PROVIDER", "TTS_PROVIDER", "WHISPER_CPP_BASE_URL", "TTS_BASE_URL", "TTS_MODEL", "TTS_VOICE"):
        monkeypatch.delenv(key, raising=False)
    config = Settings.from_env(dev_no_auth=True)
    assert (config.stt_provider, config.whisper_cpp_base_url) == ("whisper_cpp", LOCAL_STT_URL)
    assert (config.tts_provider, config.tts_base_url) == ("openai_compat", LOCAL_TTS_URL)
    assert (config.tts_model, config.tts_voice) == ("supertonic-3", "F3")
    monkeypatch.setenv("TTS_BASE_URL", "http://127.0.0.1:8091/v1")
    windows = Settings.from_env(dev_no_auth=True)
    assert (windows.tts_model, windows.tts_voice) == ("windows-ko-KR", "ko-KR")
    monkeypatch.setenv("TTS_BASE_URL", "http://127.0.0.1:9000/v1")
    other = Settings.from_env(dev_no_auth=True)
    assert (other.tts_model, other.tts_voice) == (DEFAULT_TTS_MODEL, "sohee")


def test_disconnected_speech_helpers_report_unavailability(monkeypatch):
    def disconnected(*args, **kwargs):
        raise httpx.ConnectError("Connection refused")

    monkeypatch.setattr(stt, "transcribe", disconnected)
    monkeypatch.setitem(tts.PROVIDERS, "openai_compat", disconnected)
    config = Settings(dev_no_auth=True, stt_provider="whisper_cpp", whisper_cpp_base_url=LOCAL_STT_URL,
                      tts_provider="openai_compat", tts_base_url=LOCAL_TTS_URL)
    with TestClient(create_app(config)) as client:
        recognized = client.post("/api/voice/transcribe", files={"audio": ("voice.webm", b"voice")})
        spoken = client.post("/api/voice/speak", json={"text": "안녕하세요"})
    assert recognized.status_code == spoken.status_code == 503
    assert "음성 인식 서버" in recognized.json()["detail"]
    assert "재생 서버" in spoken.json()["detail"]


@pytest.mark.parametrize("provider", ["stt_provider", "tts_provider"])
def test_unknown_provider_refuses_startup(provider):
    with pytest.raises(ValueError, match="Unknown .*_PROVIDER: missing"):
        with TestClient(create_app(Settings(dev_no_auth=True, **{provider: "missing"}))):
            pass


def test_openai_requires_api_key():
    with pytest.raises(ValueError, match="OPENAI_API_KEY is required"):
        with TestClient(create_app(Settings(dev_no_auth=True, stt_provider="openai"))):
            pass
