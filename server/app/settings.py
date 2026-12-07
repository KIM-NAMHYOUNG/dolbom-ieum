import os
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from urllib.parse import urlsplit

DEFAULT_TTS_MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
DEFAULT_TTS_INSTRUCTIONS = "따뜻하고 차분한 목소리로, 한국어를 천천히 또박또박 읽어 주세요."
LOCAL_STT_URL = "http://127.0.0.1:8179"
LOCAL_TTS_URL = "http://127.0.0.1:8094/v1"
LOCAL_TTS_MODEL = "supertonic-3"
LOCAL_TTS_VOICE = "F3"
MONOROUTER_URL = "https://monogpt.kr/api/monorouter/v1/anthropic"
CLAUDE_MODEL = "claude-haiku-5-5"


def voice_base_url(value: str | None, variable: str) -> str:
    if not value:
        raise ValueError(f"{variable} is required for the self-hosted provider")
    try:
        parsed = urlsplit(value)
        valid = (
            parsed.scheme in ("http", "https") and parsed.hostname and not parsed.username
            and parsed.password is None and "@" not in parsed.netloc
            and not any(character.isspace() or character in "?#\\" for character in value)
            and (parsed.port is None or 1 <= parsed.port <= 65535)
        )
    except ValueError:
        valid = False
    if not valid:
        raise ValueError(f"{variable} must be an HTTP(S) base URL without credentials, query, or fragment")
    return value.rstrip("/")


@dataclass(frozen=True)
class Settings:
    demo_passcode: str | None = None
    dev_no_auth: bool = False
    stt_provider: str = "fake"
    tts_provider: str = "fake"
    openai_api_key: str | None = None
    openai_stt_model: str = "gpt-4o-transcribe"
    openai_tts_model: str = "gpt-4o-mini-tts"
    openai_tts_voice: str = "alloy"
    max_audio_bytes: int = 10 * 1024 * 1024

    llm_provider: str = "none"
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_dialogue_model: str | None = None
    llm_api_key: str = "EMPTY"
    codex_command: str | None = None
    llm_timeout_s: float = 30.0
    llm_extraction_timeout_s: float = 90.0
    max_silences: int = 2
    requests_per_minute: int = 120
    demo_records: bool = False
    draft_db_path: Path | None = None
    session_db_path: Path | None = None
    whisper_cpp_base_url: str | None = None
    whisper_cpp_api_key: str | None = None
    stt_timeout_s: float = 15.0
    tts_base_url: str | None = None
    tts_api_key: str | None = None
    tts_model: str = DEFAULT_TTS_MODEL
    tts_voice: str = "sohee"
    tts_language: str | None = "Korean"
    tts_instructions: str | None = DEFAULT_TTS_INSTRUCTIONS
    tts_speed: float | None = None
    tts_response_format: str = "wav"
    tts_timeout_s: float = 20.0

    emergency_ai: bool = False
    emergency_ai_api_key: str | None = None
    emergency_ai_base_url: str = MONOROUTER_URL
    emergency_ai_model: str = CLAUDE_MODEL
    emergency_ai_timeout_s: float = 3.0
    listen_ai: bool = False

    @property
    def streams_speech(self) -> bool:
        return self.tts_provider == "openai_compat" and self.tts_response_format == "mp3"

    def __post_init__(self) -> None:
        if not self.dev_no_auth and not self.demo_passcode:
            raise ValueError("DEMO_PASSCODE is required unless DEV_NO_AUTH=1")
        if self.llm_provider == "openai_compat" and (not self.llm_base_url or not self.llm_model):
            raise ValueError("LLM_BASE_URL and LLM_MODEL are required for openai_compat")
        if self.llm_provider == "claude" and self.llm_api_key in ("", "EMPTY"):
            raise ValueError("LLM_API_KEY is required for claude")
        if not isfinite(self.llm_timeout_s) or self.llm_timeout_s <= 0:
            raise ValueError("LLM_TIMEOUT_S must be a positive finite number")
        if not isfinite(self.llm_extraction_timeout_s) or self.llm_extraction_timeout_s <= 0:
            raise ValueError("LLM_EXTRACTION_TIMEOUT_S must be a positive finite number")
        if self.max_silences < 1:
            raise ValueError("MAX_SILENCES must be at least 1")
        if type(self.requests_per_minute) is not int or self.requests_per_minute < 0:
            raise ValueError("REQUESTS_PER_MINUTE must be a non-negative integer")
        if self.max_audio_bytes <= 0:
            raise ValueError("MAX_AUDIO_BYTES must be a positive integer")
        if self.stt_provider == "whisper_cpp":
            voice_base_url(self.whisper_cpp_base_url, "WHISPER_CPP_BASE_URL")
        if self.tts_provider == "openai_compat":
            voice_base_url(self.tts_base_url, "TTS_BASE_URL")
            if not self.tts_model.strip() or not self.tts_voice.strip():
                raise ValueError("TTS_MODEL and TTS_VOICE must be non-empty for openai_compat")
        if self.emergency_ai:
            if not self.emergency_ai_api_key:
                raise ValueError("EMERGENCY_AI_API_KEY is required when EMERGENCY_AI=1")
            voice_base_url(self.emergency_ai_base_url, "EMERGENCY_AI_BASE_URL")
        elif self.listen_ai:
            raise ValueError("LISTEN_AI=1 needs EMERGENCY_AI=1")
        for variable, timeout in (("STT_TIMEOUT_S", self.stt_timeout_s), ("TTS_TIMEOUT_S", self.tts_timeout_s),
                                  ("EMERGENCY_AI_TIMEOUT_S", self.emergency_ai_timeout_s)):
            if not isfinite(timeout) or timeout <= 0:
                raise ValueError(f"{variable} must be a positive finite number")
        if self.tts_speed is not None and not 0.25 <= self.tts_speed <= 4:
            raise ValueError("TTS_SPEED must be between 0.25 and 4")
        if self.tts_response_format not in ("wav", "mp3"):
            raise ValueError("TTS_RESPONSE_FORMAT must be wav or mp3")

    @classmethod
    def from_env(cls, *, dev_no_auth: bool | None = None) -> "Settings":
        try:
            max_audio_bytes = int(os.environ.get("MAX_AUDIO_BYTES", str(10 * 1024 * 1024)))
        except ValueError as exc:
            raise ValueError("MAX_AUDIO_BYTES must be a positive integer") from exc
        demo_records = os.environ.get("DEMO_RECORDS") == "1"
        draft_db_default = ".cache/dolbom-drafts-demo.db" if demo_records else ".cache/dolbom-drafts.db"
        session_db_default = ".cache/dolbom-sessions-demo.db" if demo_records else ".cache/dolbom-sessions.db"
        tts_speed = os.environ.get("TTS_SPEED")
        tts_url = os.environ.get("TTS_BASE_URL", "").strip().rstrip("/") or LOCAL_TTS_URL
        model, voice = {
            LOCAL_TTS_URL: (LOCAL_TTS_MODEL, LOCAL_TTS_VOICE),
            "http://127.0.0.1:8091/v1": ("windows-ko-KR", "ko-KR"),
        }.get(tts_url, (DEFAULT_TTS_MODEL, "sohee"))
        return cls(
            demo_passcode=os.environ.get("DEMO_PASSCODE"),
            dev_no_auth=(os.environ.get("DEV_NO_AUTH") == "1") if dev_no_auth is None else dev_no_auth,
            stt_provider=os.environ.get("STT_PROVIDER", "whisper_cpp"),
            tts_provider=os.environ.get("TTS_PROVIDER", "openai_compat"),
            openai_api_key=os.environ.get("OPENAI_API_KEY"),
            openai_stt_model=os.environ.get("OPENAI_STT_MODEL", "gpt-4o-transcribe"),
            openai_tts_model=os.environ.get("OPENAI_TTS_MODEL", "gpt-4o-mini-tts"),
            openai_tts_voice=os.environ.get("OPENAI_TTS_VOICE", "alloy"),
            max_audio_bytes=max_audio_bytes,
            llm_provider=os.environ.get("LLM_PROVIDER", "none"),
            llm_base_url=os.environ.get("LLM_BASE_URL") or None,
            llm_model=os.environ.get("LLM_MODEL") or None,
            llm_dialogue_model=os.environ.get("LLM_DIALOGUE_MODEL", "").strip() or None,
            llm_api_key=os.environ.get("LLM_API_KEY", "EMPTY"),
            codex_command=os.environ.get("CODEX_COMMAND", "").strip() or None,
            llm_timeout_s=float(os.environ.get("LLM_TIMEOUT_S", "30")),
            llm_extraction_timeout_s=float(os.environ.get("LLM_EXTRACTION_TIMEOUT_S", "90")),
            max_silences=int(os.environ.get("MAX_SILENCES", "2")),
            requests_per_minute=int(os.environ.get("REQUESTS_PER_MINUTE", "120")),
            demo_records=demo_records,
            draft_db_path=Path(os.environ.get("DRAFT_DB_PATH") or draft_db_default),
            session_db_path=Path(os.environ.get("SESSION_DB_PATH") or session_db_default),
            whisper_cpp_base_url=os.environ.get("WHISPER_CPP_BASE_URL", "").strip() or LOCAL_STT_URL,
            whisper_cpp_api_key=os.environ.get("WHISPER_CPP_API_KEY") or None,
            stt_timeout_s=float(os.environ.get("STT_TIMEOUT_S", "15")),
            tts_base_url=tts_url,
            tts_api_key=os.environ.get("TTS_API_KEY") or None,
            tts_model=os.environ.get("TTS_MODEL", model).strip(),
            tts_voice=os.environ.get("TTS_VOICE", voice).strip(),
            tts_language=os.environ.get("TTS_LANGUAGE", "Korean").strip() or None,
            tts_instructions=os.environ.get("TTS_INSTRUCTIONS", DEFAULT_TTS_INSTRUCTIONS).strip() or None,
            tts_speed=float(tts_speed) if tts_speed else None,
            tts_response_format=os.environ.get("TTS_RESPONSE_FORMAT", "wav").strip(),
            tts_timeout_s=float(os.environ.get("TTS_TIMEOUT_S", "20")),
            emergency_ai=os.environ.get("EMERGENCY_AI") == "1",
            emergency_ai_api_key=os.environ.get("EMERGENCY_AI_API_KEY", "").strip() or None,
            emergency_ai_base_url=os.environ.get("EMERGENCY_AI_BASE_URL", "").strip() or MONOROUTER_URL,
            emergency_ai_model=os.environ.get("EMERGENCY_AI_MODEL", "").strip() or CLAUDE_MODEL,
            emergency_ai_timeout_s=float(os.environ.get("EMERGENCY_AI_TIMEOUT_S", "3")),
            listen_ai=os.environ.get("LISTEN_AI") == "1",
        )
