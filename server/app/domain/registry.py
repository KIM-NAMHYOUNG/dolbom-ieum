from pathlib import Path
from typing import TypeAlias

import yaml
from pydantic import TypeAdapter

from app.domain.models import DomainId, DomainSpec, SupportPlan

Registry: TypeAlias = dict[DomainId, DomainSpec]


def load_registry(path: Path) -> Registry:
    payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or "domains" not in payload:
        raise ValueError("Registry must contain a domains list")
    domains = TypeAdapter(list[DomainSpec]).validate_python(payload["domains"])
    registry: Registry = {}
    rule_ids: set[str] = set()
    for domain in domains:
        if domain.id in registry:
            raise ValueError(f"Domain {domain.id}: duplicate domain")
        items = {item.key: item for item in domain.items}
        if domain.question_item is not None and domain.question_item not in items:
            raise ValueError(f"Domain {domain.id}: unknown question item {domain.question_item}")
        for question, item in domain.question_items.items():
            if question not in domain.questions:
                raise ValueError(f"Domain {domain.id}: question metadata is not in the catalog")
            if item not in items:
                raise ValueError(f"Domain {domain.id}: unknown question item {item}")
        if domain.question_items and domain.question_item is not None and (
            domain.question_items.get(domain.questions[0]) != domain.question_item
        ):
            raise ValueError(f"Domain {domain.id}: primary question metadata does not match question_item")
        for rule in domain.rules:
            if rule.id in rule_ids:
                raise ValueError(f"Domain {domain.id}, rule {rule.id}: duplicate rule ID")
            rule_ids.add(rule.id)
            if rule.item not in items:
                raise ValueError(f"Domain {domain.id}, rule {rule.id}: unknown item {rule.item}")
            item = items[rule.item]
            if rule.kind == "event":
                valid = (
                    item.kind == "bool" and isinstance(rule.equals, bool)
                ) or (
                    item.kind == "choice" and rule.equals in item.options
                )
                if not valid:
                    raise ValueError(f"Domain {domain.id}, rule {rule.id}: equals does not fit item")
            elif item.kind not in ("count", "scale"):
                raise ValueError(f"Domain {domain.id}, rule {rule.id}: trend requires a numeric item")
        registry[domain.id] = domain
    missing = set(DomainId) - registry.keys()
    if missing:
        names = ", ".join(sorted(missing))
        raise ValueError(f"Missing domains: {names}")
    return registry


def load_plan(path: Path) -> SupportPlan:
    return SupportPlan.model_validate_json(path.read_text(encoding="utf-8"))
