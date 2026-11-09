import io
import wave
from collections.abc import Callable

from openai import OpenAI

from app.settings import Settings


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


PROVIDERS: dict[str, Callable[[str, Settings], tuple[bytes, str]]] = {
    "fake": fake,
    "openai": openai,
}
