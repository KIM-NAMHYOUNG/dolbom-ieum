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
    # Pydantic coerces numeric event values to bool; preserve the YAML scalar type.
    if isinstance(payload["domains"], list):
        for source in payload["domains"]:
            if not isinstance(source, dict) or not isinstance(source.get("rules"), list):
                continue
            for rule in source["rules"]:
                if (
                    isinstance(rule, dict) and rule.get("kind") == "event"
                    and not isinstance(rule.get("equals"), (bool, str))
                ):
                    raise ValueError(
                        f"Domain {source.get('id')}, rule {rule.get('id')}: equals must be bool or str"
                    )
    domains = TypeAdapter(list[DomainSpec]).validate_python(payload["domains"])
    registry: Registry = {}
    for domain in domains:
        if domain.id in registry:
            rule_ids = ", ".join(rule.id for rule in domain.rules) or "<none>"
            raise ValueError(f"Domain {domain.id}, rule {rule_ids}: duplicate domain")
        items = {item.key: item for item in domain.items}
        for rule in domain.rules:
            if rule.item not in items:
                raise ValueError(f"Domain {domain.id}, rule {rule.id}: unknown item {rule.item}")
            if rule.kind == "event":
                item = items[rule.item]
                valid = (
                    item.kind == "bool" and isinstance(rule.equals, bool)
                ) or (
                    item.kind == "choice" and rule.equals in item.options
                )
                if not valid:
                    raise ValueError(f"Domain {domain.id}, rule {rule.id}: equals does not fit item")
        registry[domain.id] = domain
    missing = set(DomainId) - registry.keys()
    if missing:
        names = ", ".join(sorted(missing))
        raise ValueError(f"Domain {names}, rule <none>: missing domain")
    return registry


def load_plan(path: Path) -> SupportPlan:
    return SupportPlan.model_validate_json(path.read_text(encoding="utf-8"))
