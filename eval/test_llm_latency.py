from datetime import datetime, timezone

import pytest

from app.io.llm import LLM, ScriptedProvider
from eval import llm_latency


def test_latency_cli_environment_overrides_and_nearest_rank(tmp_path, monkeypatch, capsys):
    prompt_dir = tmp_path / "data" / "prompts"
    prompt_dir.mkdir(parents=True)
    (prompt_dir / "dialogue_system.md").write_text("공감한 뒤 질문하세요")
    (tmp_path / "eval").mkdir()
    provider = ScriptedProvider(["그러셨군요. 약은 드셨어요?"] * 10)
    settings = []

    def build(config):
        settings.append(config)
        return LLM(provider)

    class Clock:
        @classmethod
        def now(cls, tz):
            return datetime(2026, 11, 10, tzinfo=timezone.utc)

    timer = iter(value for n in range(1, 11) for value in (0, n / 1000))
    monkeypatch.setattr(llm_latency, "ROOT", tmp_path)
    monkeypatch.setattr(llm_latency, "build_llm", build)
    monkeypatch.setattr(llm_latency, "datetime", Clock)
    monkeypatch.setattr(llm_latency, "perf_counter", lambda: next(timer))
    monkeypatch.setenv("LLM_BASE_URL", "http://env/v1")
    monkeypatch.setenv("LLM_MODEL", "env-model")
    monkeypatch.setattr("sys.argv", ["llm_latency.py", "--n", "10", "--base-url", "http://local/v1", "--model", "local-model"])
    llm_latency.main()
    assert (settings[0].llm_provider, settings[0].llm_base_url, settings[0].llm_model) == (
        "openai_compat", "http://local/v1", "local-model",
    )
    summary = "2026-11-10T00:00:00+00:00 model=local-model base_url=http://local/v1 n=10 median=5.5 ms p90=9.0 ms\n"
    assert (tmp_path / "eval" / "latency.md").read_text() == summary
    assert capsys.readouterr().out.endswith("Call 10/10: 10.0 ms\n" + summary)
    assert len(provider.requests) == 10
    assert provider.requests[0].system == "공감한 뒤 질문하세요"
    assert [m.role for m in provider.requests[0].messages] == ["user"]
    assert provider.requests[0].messages[0].content == (
        '{"elder_statement": "네, 밥하고 국을 먹었어요.", "recent_dialogue": '
        '[{"speaker": "ai", "text": "오늘 아침은 드셨어요? 뭘 드셨어요?"}, '
        '{"speaker": "elder", "text": "네, 밥하고 국을 먹었어요."}], '
        '"current_question": "오늘 드셔야 할 약은 챙겨 드셨어요?"}'
    )


def test_latency_cli_rejects_zero_calls(monkeypatch):
    monkeypatch.setattr("sys.argv", ["llm_latency.py", "--n", "0"])
    with pytest.raises(SystemExit) as error:
        llm_latency.main()
    assert error.value.code == 2
