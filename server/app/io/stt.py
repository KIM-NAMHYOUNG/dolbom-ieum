import re
from dataclasses import dataclass
from mimetypes import guess_type
from pathlib import PurePath
from typing import Protocol

import httpx
from openai import OpenAI

from app.settings import Settings, voice_base_url


class Provider(Protocol):
    def __call__(self, audio: bytes, filename: str, settings: Settings,
                 *, content_type: str | None = None) -> str: ...


@dataclass(frozen=True)
class Transcript:
    text: str
    needs_review: bool = False


def fake(audio: bytes, filename: str, settings: Settings, *, content_type: str | None = None) -> str:
    return "테스트 음성입니다"


def openai(audio: bytes, filename: str, settings: Settings, *, content_type: str | None = None) -> str:
    with OpenAI(api_key=settings.openai_api_key) as client:
        response = client.audio.transcriptions.create(
            file=(filename, audio),
            model=settings.openai_stt_model,
            language="ko",
            response_format="text",
        )
    return response


def _whisper_transcript(audio: bytes, filename: str, settings: Settings, *, content_type: str | None = None) -> Transcript:
    base_url = voice_base_url(settings.whisper_cpp_base_url, "WHISPER_CPP_BASE_URL")
    # whisper-server logs the upload name. Send only a generic name with the container suffix.
    suffix = PurePath(filename).suffix.lower()
    safe_name = "recording" + (suffix if re.fullmatch(r"\.[a-z0-9]{1,8}", suffix) else "")
    media_type = (content_type or "").split(";", 1)[0].lower().strip()
    if not re.fullmatch(r"(?:audio|video)/[a-z0-9.+-]+", media_type):
        media_type = guess_type(safe_name)[0] or "application/octet-stream"
    headers = {"Accept": "application/json"}
    if settings.whisper_cpp_api_key:
        headers["Authorization"] = f"Bearer {settings.whisper_cpp_api_key}"
    with httpx.Client(timeout=settings.stt_timeout_s, trust_env=False) as client:
        response = client.post(
            f"{base_url}/inference",
            files={"file": (safe_name, audio, media_type)},
            data={"language": "ko", "response_format": "json"},
            headers=headers,
        )
        response.raise_for_status()
        if response.headers.get("Content-Type", "").split(";", 1)[0].lower().strip() != "application/json":
            raise ValueError("Whisper returned a non-JSON response")
        payload = response.json()
    if not isinstance(payload, dict) or not isinstance(payload.get("text"), str):
        raise ValueError("Whisper returned an invalid transcript")
    needs_review = payload.get("needs_review", False)
    if not isinstance(needs_review, bool):
        raise ValueError("Whisper returned an invalid review flag")
    return Transcript(payload["text"].strip(), needs_review)


def whisper_cpp(audio: bytes, filename: str, settings: Settings, *, content_type: str | None = None) -> str:
    return _whisper_transcript(audio, filename, settings, content_type=content_type).text


PROVIDERS: dict[str, Provider] = {
    "fake": fake,
    "openai": openai,
    "whisper_cpp": whisper_cpp,
}


def transcribe(audio: bytes, filename: str, settings: Settings, *, content_type: str | None = None) -> Transcript:
    if settings.stt_provider == "whisper_cpp":
        return _whisper_transcript(audio, filename, settings, content_type=content_type)
    return Transcript(PROVIDERS[settings.stt_provider](audio, filename, settings, content_type=content_type))
