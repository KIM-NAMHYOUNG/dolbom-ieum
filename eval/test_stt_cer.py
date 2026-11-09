import os
import re
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

import pytest

from eval.stt_cer import cer


@pytest.mark.parametrize("reference,hypothesis,expected", [
    ("안녕하세요", "안녕하세요", 0.0),
    ("안녕 하세요!", "안녕하세요", 0.0),
    ("밥을먹었어", "밥을먹었다", 0.2),
    (unicodedata.normalize("NFD", "안녕하세요"), "안녕하세요", 0.0),
    ("가나", "가나다", 0.5),
    ("가나다", "가", 2 / 3),
    ("", "", 0.0),
    ("! ", "가", 1.0),
])
def test_cer(reference, hypothesis, expected):
    assert cer(reference, hypothesis) == expected


def test_fake_provider_cli_writes_report(tmp_path):
    root = Path(__file__).resolve().parents[1]
    evaluation = tmp_path / "eval"
    audio = evaluation / "stt" / "audio"
    audio.mkdir(parents=True)
    (tmp_path / "server").symlink_to(root / "server", target_is_directory=True)
    shutil.copy(root / "eval" / "stt_cer.py", evaluation / "stt_cer.py")
    (audio / "hello.wav").write_bytes(b"voice")
    (audio.parent / "manifest.csv").write_text(
        "file,reference\nhello.wav,테스트 음성입니다\n", encoding="utf-8"
    )
    result = subprocess.run(
        [sys.executable, str(evaluation / "stt_cer.py"), "--providers", "fake"],
        env={**os.environ, "DEV_NO_AUTH": "1"},
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout == "Wrote eval/stt/report.md\n"
    report = (audio.parent / "report.md").read_text(encoding="utf-8")
    assert re.fullmatch(
        r"\| File \| Provider \| CER \| ms \|\n"
        r"\| --- \| --- \| ---: \| ---: \|\n"
        r"\| hello.wav \| fake \| 0\.0000 \| \d+ \|\n"
        r"\| Mean \| fake \| 0\.0000 \| \d+\.0 \|\n",
        report,
    )
