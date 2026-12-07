import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from uuid import uuid4

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))

from app.dialogue.phrasing import LLMPhraser, TemplatePhraser
from app.dialogue.service import CheckinService
from app.domain.registry import load_registry
from app.io.llm import build_llm
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard
from app.settings import Settings
from app.store import Store
from eval.simulator import ScriptedElder


def run(scenario_id: str, out_dir: Path) -> dict:
    if Path(scenario_id).name != scenario_id:
        raise ValueError("Scenario must be an id")
    data = ROOT / "data"
    scenario = yaml.safe_load((data / "scenarios" / f"{scenario_id}.yaml").read_text(encoding="utf-8"))
    settings = Settings.from_env(dev_no_auth=True)
    llm = build_llm(settings)
    registry = load_registry(data / "domains.yaml")
    lexicon = Lexicon.load(data / "safety" / "lexicon.yaml")
    guard = OutputGuard.load(data / "safety" / "output_guard.yaml")
    template = TemplatePhraser(lexicon)
    dialogue_llm = build_llm(settings, purpose="dialogue")
    phraser = LLMPhraser(dialogue_llm, guard, template, (data / "prompts" / "dialogue_system.md").read_text(
        encoding="utf-8")) if dialogue_llm else template
    store = Store.load(data / "plans")
    service = CheckinService(store, registry, lexicon, phraser, llm,
                             (data / "prompts" / "extract_system.md").read_text(encoding="utf-8"),
                             settings.max_silences, lambda: datetime.now(timezone.utc), lambda: str(uuid4()))
    elder = ScriptedElder(scenario)
    view = service.start(scenario["client_id"])
    for _ in range(50):
        if not view["awaiting_reply"]:
            break
        with store.lock:
            record = store.sessions[view["id"]]
            text = elder.answer(record.dialogue.phase, record.agenda)
        view = service.reply(view["id"], text)
    if view["awaiting_reply"]:
        raise RuntimeError("Scenario exceeded 50 steps")
    service.run_extraction(view["id"])
    view = service.view(view["id"])
    for turn in view["turns"]:
        print(f"[{turn['index']}] {'어르신' if turn['speaker'] == 'elder' else 'AI'}: {turn['text']}")
    print(f"outcome: {view['state']}")
    print("facts: " + json.dumps(view["facts"], ensure_ascii=False))
    print(f"rejected_facts: {view['rejected_facts']}")
    print(f"extraction: {view['extraction']}")
    if view["extraction_note"]:
        print(view["extraction_note"])
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / f"{scenario_id}-{view['id']}.json").write_text(
        json.dumps(view, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return view


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--out-dir", type=Path, default=ROOT / "eval" / "runs")
    args = parser.parse_args()
    run(args.scenario, args.out_dir)


if __name__ == "__main__":
    main()
