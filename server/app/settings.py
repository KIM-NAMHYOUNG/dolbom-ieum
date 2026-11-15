import os
from dataclasses import dataclass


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
    llm_api_key: str = "EMPTY"
    llm_timeout_s: float = 30.0
    max_silences: int = 2

    def __post_init__(self) -> None:
        if not self.dev_no_auth and not self.demo_passcode:
            raise ValueError("DEMO_PASSCODE is required unless DEV_NO_AUTH=1")
        if self.llm_provider == "openai_compat" and (not self.llm_base_url or not self.llm_model):
            raise ValueError("LLM_BASE_URL and LLM_MODEL are required for openai_compat")
        if self.max_silences < 1:
            raise ValueError("MAX_SILENCES must be at least 1")
        if self.max_audio_bytes <= 0:
            raise ValueError("MAX_AUDIO_BYTES must be a positive integer")

    @classmethod
    def from_env(cls, *, dev_no_auth: bool | None = None) -> "Settings":
        try:
            max_audio_bytes = int(os.environ.get("MAX_AUDIO_BYTES", str(10 * 1024 * 1024)))
        except ValueError as exc:
            raise ValueError("MAX_AUDIO_BYTES must be a positive integer") from exc
        return cls(
            demo_passcode=os.environ.get("DEMO_PASSCODE"),
            dev_no_auth=(os.environ.get("DEV_NO_AUTH") == "1") if dev_no_auth is None else dev_no_auth,
            stt_provider=os.environ.get("STT_PROVIDER", "fake"),
            tts_provider=os.environ.get("TTS_PROVIDER", "fake"),
            openai_api_key=os.environ.get("OPENAI_API_KEY"),
            openai_stt_model=os.environ.get("OPENAI_STT_MODEL", "gpt-4o-transcribe"),
            openai_tts_model=os.environ.get("OPENAI_TTS_MODEL", "gpt-4o-mini-tts"),
            openai_tts_voice=os.environ.get("OPENAI_TTS_VOICE", "alloy"),
            max_audio_bytes=max_audio_bytes,
            llm_provider=os.environ.get("LLM_PROVIDER", "none"),
            llm_base_url=os.environ.get("LLM_BASE_URL") or None,
            llm_model=os.environ.get("LLM_MODEL") or None,
            llm_api_key=os.environ.get("LLM_API_KEY", "EMPTY"),
            llm_timeout_s=float(os.environ.get("LLM_TIMEOUT_S", "30")),
            max_silences=int(os.environ.get("MAX_SILENCES", "2")),
        )
