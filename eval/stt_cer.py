import argparse
import csv
import statistics
import sys
import unicodedata
from pathlib import Path
from time import perf_counter

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / "server"))

from app.io.stt import PROVIDERS
from app.settings import Settings


def cer(reference: str, hypothesis: str) -> float:
    def normalize(text: str) -> str:
        return "".join(
            char for char in unicodedata.normalize("NFC", text)
            if not char.isspace() and not unicodedata.category(char).startswith("P")
        )

    reference, hypothesis = normalize(reference), normalize(hypothesis)
    if not reference:
        return 0.0 if not hypothesis else 1.0
    previous = list(range(len(hypothesis) + 1))
    for row, expected in enumerate(reference, start=1):
        current = [row]
        for column, actual in enumerate(hypothesis, start=1):
            current.append(min(
                current[-1] + 1,
                previous[column] + 1,
                previous[column - 1] + (expected != actual),
            ))
        previous = current
    return previous[-1] / len(reference)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--providers", default="fake")
    args = parser.parse_args()
    providers = [name.strip() for name in args.providers.split(",")]
    for provider in providers:
        if provider not in PROVIDERS:
            parser.error(f"Unknown STT provider: {provider}")
    settings = Settings.from_env()
    if "openai" in providers and not settings.openai_api_key:
        parser.error("OPENAI_API_KEY is required for the openai provider")
    directory = PROJECT_ROOT / "eval" / "stt"
    manifest = directory / "manifest.csv"
    if not manifest.is_file():
        parser.error("eval/stt/manifest.csv is missing; use manifest.example.csv with your audio files")
    with manifest.open(encoding="utf-8", newline="") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != ["file", "reference"]:
            parser.error("Manifest columns must be file,reference")
        rows = list(reader)
    if not rows:
        parser.error("Manifest must contain at least one audio file")
    lines = ["| File | Provider | CER | ms |", "| --- | --- | ---: | ---: |"]
    scores: dict[str, list[tuple[float, int]]] = {name: [] for name in providers}
    audio_root = (directory / "audio").resolve()
    for row in rows:
        audio_path = (audio_root / row["file"]).resolve()
        if not audio_path.is_relative_to(audio_root):
            parser.error(f"Audio path must stay within eval/stt/audio: {row['file']}")
        audio = audio_path.read_bytes()
        for provider in providers:
            started = perf_counter()
            hypothesis = PROVIDERS[provider](audio, audio_path.name, settings)
            elapsed = int((perf_counter() - started) * 1000)
            score = cer(row["reference"], hypothesis)
            scores[provider].append((score, elapsed))
            filename = row["file"].replace("|", "\\|")
            lines.append(f"| {filename} | {provider} | {score:.4f} | {elapsed} |")
    for provider, measurements in scores.items():
        mean_cer = statistics.mean(score for score, _ in measurements)
        mean_ms = statistics.mean(elapsed for _, elapsed in measurements)
        lines.append(f"| Mean | {provider} | {mean_cer:.4f} | {mean_ms:.1f} |")
    report = directory / "report.md"
    report.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Wrote {report.relative_to(PROJECT_ROOT)}")


if __name__ == "__main__":
    main()
