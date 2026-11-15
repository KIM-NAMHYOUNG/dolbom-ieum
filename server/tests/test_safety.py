from pathlib import Path
import re
import unicodedata

import pytest
import yaml
from pydantic import ValidationError

from app.safety.emergency import EmergencyHit, Lexicon, Level, compact
from app.safety.output_guard import OutputGuard

DATA = Path(__file__).resolve().parents[2] / "data" / "safety"
CASES = yaml.safe_load((DATA / "dev_cases.yaml").read_text())
GUARD_CASES = yaml.safe_load((DATA / "output_guard.yaml").read_text())["cases"]


@pytest.fixture
def lexicon():
    return Lexicon.load(DATA / "lexicon.yaml")


@pytest.mark.parametrize("case", CASES["emergency"], ids=lambda c: c["text"])
def test_emergency(lexicon, case):
    hit = lexicon.match(case["text"])
    assert hit is not None
    assert (hit.category, hit.level) == (case["category"], case["level"])


@pytest.mark.parametrize("case", CASES["non_emergency"], ids=lambda c: c["text"])
def test_non_emergency(lexicon, case):
    hit = lexicon.match(case["text"])
    assert (hit.level.value if hit else "none") == case["level"]


@pytest.mark.parametrize("case", CASES["confirm_answers"], ids=lambda c: c["text"])
def test_confirmation(lexicon, case):
    assert lexicon.is_negative(case["text"]) is case["negative"]


@pytest.mark.parametrize("case", GUARD_CASES, ids=lambda c: c["text"])
def test_output_guard(case):
    assert OutputGuard.load(DATA / "output_guard.yaml").violation(case["text"]) == case["blocked"]


def test_guidance_contains_hotline(lexicon):
    for category in lexicon.categories.values():
        assert category.hotline in category.guidance


def test_compact_normalization():
    assert compact(unicodedata.normalize("NFD", "숨을 못 쉬겠어! 119")) == "숨을못쉬겠어119"


def test_priority_and_negation(lexicon):
    assert lexicon.match("숨이 차고 아들이 때려") == EmergencyHit(
        "abuse", Level.CERTAIN,
        "(?:아들|딸|며느리|사위|손자|손녀|남편|영감|자식|아범|어멈|요양보호사|보호사)(?:이|가|놈이|년이)?(?:자꾸|또|막|맨날|매일)?(?:때려|때렸|때리|때린|팼|패고|패서|패요|발로찼|밀쳐|밀쳤|두들겨)",
        "아들이때려",
    )
    assert lexicon.match("죽고 싶고 숨 못 쉬겠어").category == "physical"
    assert lexicon.match("숨이 찬 건 아니야") is None
    assert lexicon.match("숨 못 쉬는 건 아니야 숨 못 쉬겠어").level == Level.CERTAIN
    assert lexicon.match("숨 못 쉬겠어").matched == "숨못쉬"


@pytest.mark.parametrize("mutation, error", [
    ("regex", re.error), ("duplicate", ValueError), ("missing", ValidationError),
])
def test_bad_lexicon_fails_at_load(tmp_path, mutation, error):
    payload = yaml.safe_load((DATA / "lexicon.yaml").read_text())
    if mutation == "regex":
        payload["categories"][0]["certain"] = ["["]
    elif mutation == "duplicate":
        payload["categories"].append(payload["categories"][0])
    else:
        del payload["categories"][0]["hotline"]
    path = tmp_path / "lexicon.yaml"
    path.write_text(yaml.safe_dump(payload, allow_unicode=True))
    with pytest.raises(error):
        Lexicon.load(path)


def test_guard_order_and_bad_regex(tmp_path):
    guard = OutputGuard.load(DATA / "output_guard.yaml")
    assert guard.violation("약을 끊고 2알 드세요") == "dosage"
    path = tmp_path / "guard.yaml"
    path.write_text('version: 1\npatterns: [{id: broken, regex: "["}]\ncases: []\n')
    with pytest.raises(re.error):
        OutputGuard.load(path)
