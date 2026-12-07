from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
import json
import re
from typing import Literal, Protocol, TypeVar

import anthropic
import openai
from pydantic import BaseModel, ValidationError

from app.io.pseudonymization import Pseudonymizer
from app.settings import CLAUDE_MODEL, MONOROUTER_URL, Settings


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

    def __init__(self, base_url: str, model: str, api_key: str, timeout_s: float,
                 extraction_timeout_s: float | None = None):
        self.model = model
        self.extraction_timeout_s = extraction_timeout_s if extraction_timeout_s is not None else timeout_s
        self.client = openai.OpenAI(
            base_url=base_url, api_key=api_key, timeout=timeout_s, max_retries=0
        )

    def complete(self, request: LLMRequest) -> str:
        options = {}
        if request.json_schema is not None:
            options["timeout"] = self.extraction_timeout_s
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
        if response.choices and response.choices[0].finish_reason == "length":
            raise LLMError("Completion exceeded token limit")
        content = response.choices[0].message.content if response.choices else None
        if not content or not content.strip():
            raise LLMError("Empty completion")
        return content


class ClaudeProvider:
    """Sorts a finished conversation into facts. Calls in progress never wait for it."""

    name = "claude"
    max_tokens = 8000  # Thinking counts toward this, so the request's own limit is too small.

    def __init__(self, base_url: str, model: str, api_key: str, timeout_s: float):
        self.model = model
        self.client = anthropic.Anthropic(base_url=base_url, api_key=api_key, timeout=timeout_s, max_retries=0)

    def complete(self, request: LLMRequest) -> str:
        output = {"effort": "low"}
        if request.json_schema is not None:
            output["format"] = {"type": "json_schema", "schema": anthropic.transform_schema(request.json_schema)}
        try:
            response = self.client.messages.create(
                model=self.model, max_tokens=self.max_tokens, system=request.system, output_config=output,
                messages=[{"role": message.role, "content": message.content} for message in request.messages],
            )
        except anthropic.AnthropicError as exc:
            raise LLMError(str(exc)) from exc
        if response.stop_reason != "end_turn":
            raise LLMError("Completion did not finish")
        text = "".join(block.text for block in response.content if block.type == "text")
        if not text.strip():
            raise LLMError("Empty completion")
        return text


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
    def __init__(self, provider: Provider, *, known_identifiers: Iterable[str] = ()):
        self.provider = provider
        self.known_identifiers = tuple(known_identifiers)

    def _send(self, request: LLMRequest) -> tuple[str, Pseudonymizer]:
        pseudonyms = Pseudonymizer((request.system, *(message.content for message in request.messages)),
                                  self.known_identifiers)
        system = pseudonyms.redact(request.system)
        messages = tuple(replace(message, content=pseudonyms.redact(message.content)) for message in request.messages)
        if pseudonyms.originals:
            instruction = (
                "근거 발화 인용에 들어간 가명 토큰은 기호까지 그대로 복사하세요."
                if request.json_schema is not None else
                "가명 토큰과 가린 개인정보를 답변에 넣지 마세요."
            )
            system = f"{system}\n{instruction}"
        return self.provider.complete(replace(request, system=system, messages=messages)), pseudonyms

    def chat(self, system, messages, *, max_tokens=200, temperature=0.3) -> str:
        reply, pseudonyms = self._send(LLMRequest(system, tuple(messages), max_tokens=max_tokens,
                                                 temperature=temperature))
        if pseudonyms.unsafe_dialogue(reply):
            raise LLMError("Completion contains a private identifier")
        return reply.strip()

    def structured(self, system, user, schema: type[T], *, max_tokens=2000) -> T:
        reply, pseudonyms = self._send(LLMRequest(
            system, (ChatMessage("user", user),), schema.model_json_schema(),
            schema.__name__, max_tokens, 0,
        ))
        reply = reply.strip()
        fenced = re.fullmatch(r"```(?:json)?\s*\n?(.*?)\n?```", reply, re.DOTALL)
        if fenced:
            reply = fenced.group(1).strip()
        try:
            if pseudonyms.originals:
                payload = json.loads(reply)
                facts = payload.get("facts") if isinstance(payload, dict) else None
                if isinstance(facts, list):
                    for fact in facts:
                        if isinstance(fact, dict) and isinstance(fact.get("evidence_quote"), str):
                            fact["evidence_quote"] = pseudonyms.restore_quote(fact["evidence_quote"])
                reply = json.dumps(payload, ensure_ascii=False)
            return schema.model_validate_json(reply)
        except (json.JSONDecodeError, ValidationError, UnicodeError):
            raise LLMError("Invalid structured completion") from None


PROVIDERS: dict[str, Callable[[Settings], Provider]] = {
    "openai_compat": lambda s: OpenAICompatProvider(
        s.llm_base_url, s.llm_model, s.llm_api_key, s.llm_timeout_s, s.llm_extraction_timeout_s,
    ),
    "claude": lambda s: ClaudeProvider(
        s.llm_base_url or MONOROUTER_URL, s.llm_model or CLAUDE_MODEL, s.llm_api_key, s.llm_extraction_timeout_s,
    ),
}


def build_llm(settings: Settings, *, purpose: Literal["extraction", "dialogue"] = "extraction") -> LLM | None:
    if purpose not in ("extraction", "dialogue"):
        raise ValueError("LLM purpose must be extraction or dialogue")
    if purpose == "dialogue" and settings.llm_dialogue_model:
        settings = replace(settings, llm_model=settings.llm_dialogue_model)
    if settings.llm_provider == "none" or (settings.llm_provider == "claude" and purpose == "dialogue"):
        return None
    if settings.llm_provider == "codex_cli":
        from app.io.codex_cli import CodexCLIProvider

        return LLM(CodexCLIProvider(
            settings.codex_command, settings.llm_model, settings.llm_timeout_s,
            settings.llm_extraction_timeout_s,
        ))
    if settings.llm_provider not in PROVIDERS:
        raise ValueError(f"Unknown LLM_PROVIDER: {settings.llm_provider}")
    return LLM(PROVIDERS[settings.llm_provider](settings))
