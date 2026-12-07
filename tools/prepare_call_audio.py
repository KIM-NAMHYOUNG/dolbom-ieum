"""Prepare the built-in Korean call prompts once for immediate offline playback."""

import sys
from pathlib import Path

import httpx

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "server"))

from app.domain.registry import load_registry
from app.domain.welfare import WelfareCatalog
from app.io import tts
from app.io.speech_cache import PersistentCatalogAudio, persistable_speech_texts
from app.safety.emergency import Lexicon
from app.settings import Settings


def main() -> None:
    config = Settings.from_env(dev_no_auth=True)
    data = PROJECT / "data"
    prompts = persistable_speech_texts(load_registry(data / "domains.yaml"), Lexicon.load(data / "safety" / "lexicon.yaml"),
                                       WelfareCatalog.load(data / "welfare.yaml"))
    cache = PersistentCatalogAudio.for_settings(config, PROJECT / ".cache" / "catalog-audio.sqlite3", prompts)
    if cache is None:
        raise SystemExit("Select the local Korean Supertonic F3 voice before preparing call audio.")
    pending = sorted(text for text in prompts if cache.get(text) is None)
    if pending:
        print(f"Preparing {len(pending)} Korean prompts locally...", flush=True)
        with httpx.Client(trust_env=False, timeout=config.tts_timeout_s) as client:
            for index, text in enumerate(pending, start=1):
                audio, media_type = tts.openai_compat(text, config, client=client)
                cache.put(text, audio, media_type)
                if cache.get(text) is None:
                    raise SystemExit("Could not store the synthesized prompt in the local audio cache.")
                if index % 10 == 0:
                    print(f"{index}/{len(pending)}", flush=True)
    print(f"{len(prompts)} fixed call prompts ready.")


if __name__ == "__main__":
    main()
