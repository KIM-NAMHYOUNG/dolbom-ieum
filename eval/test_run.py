import json
import os
from pathlib import Path
import subprocess
import sys

from app.dialogue.machine import AgendaItem, Checking, Closing, Confirming, Greeting
from app.domain.models import DomainId
from eval.simulator import ScriptedElder

ROOT = Path(__file__).resolve().parents[1]


def test_offline_scenario_cli(tmp_path):
    env = {**os.environ, "LLM_PROVIDER": "none"}
    env.pop("DEMO_PASSCODE", None)
    env.pop("DEV_NO_AUTH", None)
    result = subprocess.run([sys.executable, "-m", "eval.run", "--scenario", "s01", "--out-dir", str(tmp_path)],
                            cwd=ROOT, env=env, capture_output=True, text=True, timeout=20)
    assert result.returncode == 0, result.stderr
    assert "outcome: completed\nfacts: []\nrejected_facts: 0\nextraction: skipped\nLLM이 연결되지 않아 사실 추출을 건너뛰었어요.\n" in result.stdout
    files = list(tmp_path.glob("s01-*.json"))
    assert len(files) == 1
    view = json.loads(files[0].read_text())
    assert (view["state"], view["extraction"], view["awaiting_reply"]) == ("completed", "skipped", False)
    assert [turn["text"] for turn in view["turns"][2:24:2]] == [
        "요즘 하루에 몇 끼 정도 드세요?", "오늘 드셔야 할 약은 챙겨 드셨어요?",
        "지난번 통화 이후로 넘어지신 적은 없으세요?", "지난번 통화 이후로 바깥에 몇 번 나가셨어요?",
        "요즘 아프신 데는 없으세요?", "요즘 기분은 어떠세요?", "어젯밤에는 잘 주무셨어요?",
        "요즘 씻으실 때 불편한 건 없으세요?", "청소나 빨래는 하실 만하세요?",
        "이번 주에 도시락이나 요양보호사 선생님은 잘 오셨어요?", "받으시는 서비스는 마음에 드세요?",
    ]
    assert view["turns"][3]["text"] == "아침은 걸렀어. 입맛이 없드래요. 요새 밥맛이 영 없어."
    assert view["turns"][11]["text"] == "글쎄, 그냥 그래."


def test_scripted_elder_all_phases():
    elder = ScriptedElder({"reveal": [{"domain": "meal", "say_like": "밥 먹었어"},
                                         {"domain": "meal", "say_like": "맛있었어"}], "withhold": ["sleep"]})
    agenda = (AgendaItem(DomainId.MEAL, "밥은요?"), AgendaItem(DomainId.SLEEP, "잠은요?"),
              AgendaItem(DomainId.PAIN, "아파요?"))
    assert elder.answer(Greeting(), agenda) == "그래요, 물어봐요."
    assert elder.answer(Checking(0), agenda) == "밥 먹었어 맛있었어"
    assert elder.answer(Checking(1), agenda) == "글쎄, 그냥 그래."
    assert elder.answer(Checking(2), agenda) == "글쎄, 그냥 그래."
    assert elder.answer(Closing(), agenda) == "없어요."
    assert elder.answer(Confirming("physical", Closing()), agenda) == "아니 그런 거 아니야."
