from pathlib import Path
import re

import yaml

from app.domain.models import Strict


class GuardPattern(Strict):
    id: str
    regex: str


class GuardCase(Strict):
    text: str
    blocked: str | None


class GuardData(Strict):
    version: int
    patterns: list[GuardPattern]
    cases: list[GuardCase]


class OutputGuard:
    def __init__(self, data: GuardData):
        self.patterns = [(p.id, re.compile(p.regex)) for p in data.patterns]

    @classmethod
    def load(cls, path: Path) -> "OutputGuard":
        return cls(GuardData.model_validate(yaml.safe_load(path.read_text(encoding="utf-8"))))

    def violation(self, text: str) -> str | None:
        return next((id for id, pattern in self.patterns if pattern.search(text)), None)
