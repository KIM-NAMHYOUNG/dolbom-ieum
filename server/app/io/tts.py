import io
import wave
from collections.abc import AsyncIterator
from collections.abc import Callable
from contextlib import nullcontext

import httpx
from openai import OpenAI

from app.settings import Settings, voice_base_url


def fake(text: str, settings: Settings) -> tuple[bytes, str]:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(b"\x00\x00" * 4800)
    return buffer.getvalue(), "audio/wav"


def openai(text: str, settings: Settings) -> tuple[bytes, str]:
    with OpenAI(api_key=settings.openai_api_key) as client:
        response = client.audio.speech.create(
            input=text,
            model=settings.openai_tts_model,
            voice=settings.openai_tts_voice,
            response_format="mp3",
            instructions="한국어로 천천히, 또박또박, 어르신이 듣기 편하게 읽어 주세요.",
        )
        return response.content, "audio/mpeg"


def compatible_payload(text: str, settings: Settings) -> dict:
    payload: dict[str, str | float] = {
        "input": text,
        "model": settings.tts_model,
        "voice": settings.tts_voice,
        "response_format": settings.tts_response_format,
    }
    if settings.tts_language:
        payload["language"] = settings.tts_language
    if settings.tts_instructions:
        payload["instructions"] = settings.tts_instructions
    if settings.tts_speed is not None:
        payload["speed"] = settings.tts_speed
    return payload


def compatible_headers(settings: Settings) -> dict[str, str]:
    headers = {"Accept": "audio/mpeg" if settings.tts_response_format == "mp3" else "audio/wav"}
    if settings.tts_api_key:
        headers["Authorization"] = f"Bearer {settings.tts_api_key}"
    return headers


def validate_audio(content: bytes, media_type: str, response_format: str) -> str:
    if response_format == "mp3":
        if media_type not in {"audio/mpeg", "audio/mp3"}:
            raise ValueError("Speech server returned an unexpected content type")
        if len(content) < 3 or not (content.startswith(b"ID3") or (content[0] == 0xff and content[1] & 0xe0 == 0xe0)):
            raise ValueError("Speech server returned invalid MP3 audio")
        return "audio/mpeg"
    if media_type not in {"audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave", "application/octet-stream"}:
        raise ValueError("Speech server returned an unexpected content type")
    if len(content) < 44 or content[:4] != b"RIFF" or content[8:12] != b"WAVE":
        raise ValueError("Speech server returned invalid WAV audio")
    return "audio/wav"


def openai_compat(
    text: str, settings: Settings, *, client: httpx.Client | None = None,
) -> tuple[bytes, str]:
    """Synthesize speech; an injected client remains owned by its caller."""
    base_url = voice_base_url(settings.tts_base_url, "TTS_BASE_URL")
    client_context = nullcontext(client) if client is not None else httpx.Client(
        timeout=settings.tts_timeout_s, trust_env=False,
    )
    with client_context as speech_client:
        response = speech_client.post(
            f"{base_url}/audio/speech", json=compatible_payload(text, settings),
            headers=compatible_headers(settings), timeout=settings.tts_timeout_s,
            follow_redirects=False,
        )
        response.raise_for_status()
        media_type = response.headers.get("Content-Type", "").split(";", 1)[0].lower().strip()
        content = response.content
    return content, validate_audio(content, media_type, settings.tts_response_format)


async def stream_compatible(
    text: str, settings: Settings, *, client: httpx.AsyncClient | None = None,
) -> AsyncIterator[bytes]:
    """Stream validated MP3; close the response, never an injected client."""
    if settings.tts_response_format != "mp3":
        raise ValueError("Progressive speech requires MP3")
    base_url = voice_base_url(settings.tts_base_url, "TTS_BASE_URL")
    payload = compatible_payload(text, settings) | {"stream": True}
    client_context = nullcontext(client) if client is not None else httpx.AsyncClient(
        timeout=settings.tts_timeout_s, trust_env=False,
    )
    async with client_context as speech_client:
        async with speech_client.stream(
            "POST", f"{base_url}/audio/speech", json=payload,
            headers=compatible_headers(settings), timeout=settings.tts_timeout_s,
            follow_redirects=False,
        ) as response:
            response.raise_for_status()
            media_type = response.headers.get("Content-Type", "").split(";", 1)[0].lower().strip()
            first = bytearray()
            checked = False
            size = 0
            async for chunk in response.aiter_bytes():
                if not chunk:
                    continue
                size += len(chunk)
                if size > 4 * 1024 * 1024:
                    raise ValueError("Speech audio exceeded its limit")
                if not checked:
                    first.extend(chunk)
                    if len(first) < 3:
                        continue
                    validate_audio(first, media_type, "mp3")
                    checked = True
                    yield bytes(first)
                    first.clear()
                else:
                    yield chunk
            if not checked:
                raise ValueError("Speech server returned empty audio")


PROVIDERS: dict[str, Callable[[str, Settings], tuple[bytes, str]]] = {
    "fake": fake,
    "openai": openai,
    "openai_compat": openai_compat,
}
