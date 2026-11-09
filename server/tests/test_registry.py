from pathlib import Path

import pytest
import yaml

from app.domain.registry import load_plan, load_registry

ROOT = Path(__file__).resolve().parents[2]


def test_real_registry_has_ten_domains():
    registry = load_registry(ROOT / "data" / "domains.yaml")
    assert len(registry) == 10
    assert registry["meal"].label == "식사"


def write_registry(tmp_path, change):
    payload = yaml.safe_load((ROOT / "data" / "domains.yaml").read_text(encoding="utf-8"))
    change(payload["domains"])
    path = tmp_path / "domains.yaml"
    path.write_text(yaml.safe_dump(payload, allow_unicode=True), encoding="utf-8")
    return path


def test_rule_cannot_reference_missing_item(tmp_path):
    def change(domains):
        domains[0]["rules"][0]["item"] = "missing"

    path = write_registry(tmp_path, change)
    with pytest.raises(ValueError, match="Domain meal, rule meal-fewer-meals: unknown item missing"):
        load_registry(path)


def test_missing_domain(tmp_path):
    path = write_registry(tmp_path, lambda domains: domains.pop())
    with pytest.raises(ValueError, match="Domain fall_safety, rule <none>: missing domain"):
        load_registry(path)


def test_duplicate_domain(tmp_path):
    path = write_registry(tmp_path, lambda domains: domains.append(domains[0]))
    with pytest.raises(ValueError, match="Domain meal, rule meal-fewer-meals, meal-low-appetite: duplicate"):
        load_registry(path)


@pytest.mark.parametrize("domain_index, rule_index, value, message", [
    (1, 0, "true", "Domain medication, rule medication-missed"),
    (1, 0, 1, "Domain medication, rule medication-missed"),
    (1, 0, None, "Domain medication, rule medication-missed"),
    (0, 1, "없는 선택", "Domain meal, rule meal-low-appetite"),
    (0, 1, True, "Domain meal, rule meal-low-appetite"),
])
def test_event_value_must_fit_item(tmp_path, domain_index, rule_index, value, message):
    def change(domains):
        domains[domain_index]["rules"][rule_index]["equals"] = value

    path = write_registry(tmp_path, change)
    with pytest.raises(ValueError, match=message):
        load_registry(path)


def test_plan_loads_client():
    plan = load_plan(ROOT / "data" / "plans" / "c001.json")
    assert plan.client.id == "c001"
