import argparse
import math
import statistics
from pathlib import Path
from time import perf_counter

import anthropic


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--effort", choices=["low", "medium", "high", "xhigh", "max"], required=True)
    parser.add_argument("--n", type=int, default=20)
    args = parser.parse_args()
    if args.n < 1:
        parser.error("--n must be at least 1")
    measurements = []
    client = anthropic.Anthropic(max_retries=0)
    try:
        for index in range(args.n):
            started = perf_counter()
            response = client.messages.create(
                model=args.model,
                max_tokens=1024,
                output_config={"effort": args.effort},
                system="어르신께 안부를 묻습니다. 쉬운 한국어로 짧은 질문을 딱 하나만 하세요.",
                messages=[
                    {"role": "user", "content": "안녕하세요."},
                    {"role": "assistant", "content": "오늘 아침은 드셨어요?"},
                    {"role": "user", "content": "네, 밥하고 국을 먹었어요."},
                    {"role": "user", "content": "약도 챙겨 먹었는데, 어젯밤에는 자다가 두 번 깼어요."},
                ],
            )
            elapsed = (perf_counter() - started) * 1000
            if response.stop_reason != "end_turn" or not any(
                block.type == "text" and block.text.strip() for block in response.content
            ):
                raise RuntimeError(f"Call {index + 1} did not return a complete text answer")
            measurements.append(elapsed)
            print(f"Call {index + 1}/{args.n}: {elapsed:.1f} ms", flush=True)
    finally:
        client.close()
    median = statistics.median(measurements)
    p90 = sorted(measurements)[math.ceil(0.9 * len(measurements)) - 1]
    summary = (
        f"Model {args.model}, effort {args.effort}, n={args.n}, "
        f"median={median:.1f} ms, p90={p90:.1f} ms "
        "(complete response wall time; sequential calls; retries disabled; nearest-rank p90)"
    )
    print(summary)
    with (Path(__file__).resolve().parent / "latency.md").open("a", encoding="utf-8") as report:
        report.write(summary + "\n")


if __name__ == "__main__":
    main()
