import json

import httpx
import openai
import pytest

from app.domain.models import Strict
from app.io import llm as module
from app.io.llm import ChatMessage, LLM, LLMError, LLMRequest, OpenAICompatProvider, ScriptedProvider, build_llm
from app.settings import Settings


class Result(Strict):
    answer: str


def test_scripted_chat_and_exhaustion():
    provider = ScriptedProvider([" 안녕하세요. ", lambda r: r.messages[0].content + "!"])
    llm = LLM(provider)
    assert llm.chat("친절하게", [ChatMessage("user", "안녕")]) == "안녕하세요."
    assert llm.chat("반응", [ChatMessage("user", "그래요")], max_tokens=12, temperature=0.5) == "그래요!"
    assert provider.requests == [
        LLMRequest("친절하게", (ChatMessage("user", "안녕"),), max_tokens=200),
        LLMRequest("반응", (ChatMessage("user", "그래요"),), max_tokens=12, temperature=0.5),
    ]
    with pytest.raises(LLMError, match="Script exhausted"):
        llm.chat("", [])


@pytest.mark.parametrize("response", ['{"answer":"네"}', '```json\n{"answer":"네"}\n```', '```\n{"answer":"네"}\n```'])
def test_structured_validation_and_request(response):
    provider = ScriptedProvider([response])
    assert LLM(provider).structured("추출", "대화", Result, max_tokens=100) == Result(answer="네")
    request = provider.requests[0]
    assert (request.system, request.messages, request.temperature, request.max_tokens, request.schema_name) == (
        "추출", (ChatMessage("user", "대화"),), 0, 100, "Result",
    )
    assert request.json_schema["properties"] == {"answer": {"title": "Answer", "type": "string"}}
    assert request.json_schema["additionalProperties"] is False


@pytest.mark.parametrize("response", ["bad json", "", "{}", '{"answer":1}', '{"answer":"네","extra":1}'])
def test_bad_structured_response_is_llm_error(response):
    with pytest.raises(LLMError, match="Invalid structured"):
        LLM(ScriptedProvider([response])).structured("", "", Result)


def sdk_provider(monkeypatch, handler):
    real_openai = openai.OpenAI
    received = []

    def factory(**kwargs):
        received.append(kwargs)
        return real_openai(**kwargs, http_client=httpx.Client(transport=httpx.MockTransport(handler)))

    monkeypatch.setattr(module.openai, "OpenAI", factory)
    provider = OpenAICompatProvider("http://localhost:8000/v1", "local-model", "EMPTY", 1.5)
    assert received == [{"base_url": "http://localhost:8000/v1", "api_key": "EMPTY", "timeout": 1.5, "max_retries": 0}]
    return provider


def test_openai_compat_http_payload(monkeypatch):
    received = []

    def handler(request):
        received.append((str(request.url), request.headers["authorization"], json.loads(request.content)))
        return httpx.Response(200, json={"id": "c1", "object": "chat.completion", "created": 0,
                                       "model": "local-model", "choices": [{"index": 0, "finish_reason": "stop",
                                       "message": {"role": "assistant", "content": "응답"}}]})

    provider = sdk_provider(monkeypatch, handler)
    try:
        assert provider.complete(LLMRequest("시스템", (ChatMessage("user", "말"),),
                                            {"type": "object"}, "Facts", 42, 0)) == "응답"
        assert received == [("http://localhost:8000/v1/chat/completions", "Bearer EMPTY", {
            "model": "local-model", "messages": [{"role": "system", "content": "시스템"},
                                                     {"role": "user", "content": "말"}],
            "max_tokens": 42, "temperature": 0,
            "response_format": {"type": "json_schema", "json_schema": {"name": "Facts", "schema": {"type": "object"}}},
        })]
    finally:
        provider.client.close()


@pytest.mark.parametrize("content", [None, "", "  "])
def test_empty_provider_response(monkeypatch, content):
    provider = sdk_provider(monkeypatch, lambda request: httpx.Response(200, json={
        "choices": [{"message": {"role": "assistant", "content": content}}],
    }))
    try:
        with pytest.raises(LLMError, match="Empty completion"):
            provider.complete(LLMRequest("", ()))
    finally:
        provider.client.close()


def test_provider_error_is_not_retried(monkeypatch):
    requests = []

    def handler(request):
        requests.append(str(request.url))
        return httpx.Response(503, json={"error": {"message": "unavailable"}})

    provider = sdk_provider(monkeypatch, handler)
    try:
        with pytest.raises(LLMError):
            provider.complete(LLMRequest("", ()))
        assert requests == ["http://localhost:8000/v1/chat/completions"]
    finally:
        provider.client.close()


def test_none_provider():
    assert build_llm(Settings(dev_no_auth=True)) is None


def test_unknown_provider_fails_when_built():
    with pytest.raises(ValueError, match="Unknown LLM_PROVIDER: unknown"):
        build_llm(Settings(dev_no_auth=True, llm_provider="unknown"))


@pytest.mark.parametrize("kwargs, message", [
    ({"llm_provider": "openai_compat"}, "LLM_BASE_URL and LLM_MODEL"),
    ({"llm_provider": "openai_compat", "llm_base_url": "http://localhost/v1"}, "LLM_BASE_URL and LLM_MODEL"),
    ({"max_silences": 0}, "MAX_SILENCES"),
])
def test_settings_reject_invalid_llm_config(kwargs, message):
    with pytest.raises(ValueError, match=message):
        Settings(dev_no_auth=True, **kwargs)


def test_settings_load_llm_environment(monkeypatch):
    for key, value in {"LLM_PROVIDER": "openai_compat", "LLM_BASE_URL": "http://localhost:11434/v1",
                       "LLM_MODEL": "model", "LLM_API_KEY": "local", "LLM_TIMEOUT_S": "7.5",
                       "MAX_SILENCES": "3"}.items():
        monkeypatch.setenv(key, value)
    settings = Settings.from_env(dev_no_auth=True)
    assert (settings.llm_provider, settings.llm_base_url, settings.llm_model,
            settings.llm_api_key, settings.llm_timeout_s, settings.max_silences) == (
        "openai_compat", "http://localhost:11434/v1", "model", "local", 7.5, 3,
    )
