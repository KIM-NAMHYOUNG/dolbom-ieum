from collections.abc import Callable

from openai import OpenAI

from app.settings import Settings


def fake(audio: bytes, filename: str, settings: Settings) -> str:
    return "테스트 음성입니다"


def openai(audio: bytes, filename: str, settings: Settings) -> str:
    with OpenAI(api_key=settings.openai_api_key) as client:
        response = client.audio.transcriptions.create(
            file=(filename, audio),
            model=settings.openai_stt_model,
            language="ko",
            response_format="text",
        )
    return response


PROVIDERS: dict[str, Callable[[bytes, str, Settings], str]] = {
    "fake": fake,
    "openai": openai,
}
