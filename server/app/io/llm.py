from collections.abc import Callable
from dataclasses import dataclass
import re
from typing import Literal, Protocol, TypeVar

import openai
from pydantic import BaseModel, ValidationError

from app.settings import Settings


@dataclass(frozen=True)
class ChatMessage:
    role: Literal["user", "assistant"]
    content: str


@dataclass(frozen=True)
class LLMRequest:
    system: str
    messages: tuple[ChatMessage, ...]
    json_schema: dict | None = None
    schema_name: str | None = None
    max_tokens: int = 300
    temperature: float = 0.3


class LLMError(Exception):
    pass


class Provider(Protocol):
    name: str

    def complete(self, request: LLMRequest) -> str: ...


class OpenAICompatProvider:
    name = "openai_compat"

    def __init__(self, base_url: str, model: str, api_key: str, timeout_s: float):
        self.model = model
        self.client = openai.OpenAI(
            base_url=base_url, api_key=api_key, timeout=timeout_s, max_retries=0
        )

    def complete(self, request: LLMRequest) -> str:
        options = {}
        if request.json_schema is not None:
            options["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": request.schema_name, "schema": request.json_schema},
            }
        try:
            response = self.client.chat.completions.create(
                model=self.model,
                messages=[{"role": "system", "content": request.system}]
                + [{"role": m.role, "content": m.content} for m in request.messages],
                max_tokens=request.max_tokens,
                temperature=request.temperature,
                **options,
            )
        except openai.OpenAIError as exc:
            raise LLMError(str(exc)) from exc
        content = response.choices[0].message.content if response.choices else None
        if not content or not content.strip():
            raise LLMError("Empty completion")
        return content


class ScriptedProvider:
    name = "scripted"

    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests: list[LLMRequest] = []

    def complete(self, request: LLMRequest) -> str:
        self.requests.append(request)
        try:
            response = next(self.responses)
        except StopIteration as exc:
            raise LLMError("Script exhausted") from exc
        return response(request) if callable(response) else response


T = TypeVar("T", bound=BaseModel)


class LLM:
    def __init__(self, provider: Provider):
        self.provider = provider

    def _send(self, request: LLMRequest) -> str:
        return self.provider.complete(request)

    def chat(self, system, messages, *, max_tokens=200, temperature=0.3) -> str:
        return self._send(LLMRequest(system, tuple(messages), max_tokens=max_tokens,
                                     temperature=temperature)).strip()

    def structured(self, system, user, schema: type[T], *, max_tokens=2000) -> T:
        reply = self._send(LLMRequest(
            system, (ChatMessage("user", user),), schema.model_json_schema(),
            schema.__name__, max_tokens, 0,
        )).strip()
        fenced = re.fullmatch(r"```(?:json)?\s*\n?(.*?)\n?```", reply, re.DOTALL)
        if fenced:
            reply = fenced.group(1).strip()
        try:
            return schema.model_validate_json(reply)
        except ValidationError as exc:
            raise LLMError("Invalid structured completion") from exc


PROVIDERS: dict[str, Callable[[Settings], Provider]] = {
    "openai_compat": lambda s: OpenAICompatProvider(
        s.llm_base_url, s.llm_model, s.llm_api_key, s.llm_timeout_s
    ),
}


def build_llm(settings: Settings) -> LLM | None:
    if settings.llm_provider == "none":
        return None
    if settings.llm_provider not in PROVIDERS:
        raise ValueError(f"Unknown LLM_PROVIDER: {settings.llm_provider}")
    return LLM(PROVIDERS[settings.llm_provider](settings))
