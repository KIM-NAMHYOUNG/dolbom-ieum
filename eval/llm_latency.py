import argparse
from datetime import datetime, timezone
import math
import os
from pathlib import Path
import statistics
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))

from app.dialogue.machine import Say, SayKind
from app.dialogue.phrasing import acknowledgment_messages
from app.domain.models import Speaker, Turn
from app.io.llm import LLMError, build_llm
from app.settings import Settings


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model")
    parser.add_argument("--base-url")
    parser.add_argument("--n", type=int, default=20)
    args = parser.parse_args()
    if args.n < 1:
        parser.error("--n must be at least 1")
    try:
        settings = Settings(
            dev_no_auth=True, llm_provider="openai_compat",
            llm_base_url=args.base_url or os.environ.get("LLM_BASE_URL"),
            llm_model=args.model or os.environ.get("LLM_MODEL"),
            llm_api_key=os.environ.get("LLM_API_KEY", "EMPTY"),
            llm_timeout_s=float(os.environ.get("LLM_TIMEOUT_S", "30")),
        )
    except ValueError as exc:
        parser.error(str(exc))
    llm = build_llm(settings)
    prompt = (ROOT / "data" / "prompts" / "dialogue_system.md").read_text(encoding="utf-8")
    messages = acknowledgment_messages([
        Turn(index=0, speaker=Speaker.AI, text="오늘 아침은 드셨어요? 뭘 드셨어요?"),
        Turn(index=1, speaker=Speaker.ELDER, text="네, 밥하고 국을 먹었어요."),
    ], Say(SayKind.QUESTION, question="오늘 드셔야 할 약은 챙겨 드셨어요?"))
    measurements = []
    try:
        for index in range(args.n):
            started = perf_counter()
            reply = llm.chat(prompt, messages)
            if not reply:
                raise LLMError("Empty completion")
            elapsed = (perf_counter() - started) * 1000
            measurements.append(elapsed)
            print(f"Call {index + 1}/{args.n}: {elapsed:.1f} ms", flush=True)
    except LLMError as exc:
        parser.exit(1, f"LLM failed: {exc}\n")
    median = statistics.median(measurements)
    p90 = sorted(measurements)[math.ceil(0.9 * len(measurements)) - 1]
    summary = (
        f"{datetime.now(timezone.utc).isoformat()} model={settings.llm_model} "
        f"base_url={settings.llm_base_url} n={args.n} median={median:.1f} ms p90={p90:.1f} ms"
    )
    print(summary)
    with (ROOT / "eval" / "latency.md").open("a", encoding="utf-8") as report:
        report.write(summary + "\n")


if __name__ == "__main__":
    main()
