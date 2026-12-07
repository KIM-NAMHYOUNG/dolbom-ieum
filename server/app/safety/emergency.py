from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
import re
import unicodedata

import yaml

from app.domain.models import Strict


class Level(StrEnum):
    CERTAIN = "certain"
    AMBIGUOUS = "ambiguous"


@dataclass(frozen=True)
class EmergencyHit:
    category: str
    level: Level
    pattern: str
    matched: str


class Category(Strict):
    id: str
    label: str
    hotline: str
    guidance: str
    confirm: str
    certain: list[str]
    ambiguous: list[str]


class LexiconData(Strict):
    version: int
    gap: str
    categories: list[Category]
    idioms: list[str]
    negation_after: list[str]
    confirm_no: list[str]
    confirm_not_okay: list[str]


def compact(text: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFC", text) if ch.isalnum())


class Lexicon:
    def __init__(self, data: LexiconData):
        self.categories = {category.id: category for category in data.categories}
        if len(self.categories) != len(data.categories):
            raise ValueError("Duplicate category id")
        self.idioms = tuple(map(re.compile, data.idioms))
        self.negations = tuple(map(re.compile, data.negation_after))
        self.confirm_no = tuple(map(re.compile, data.confirm_no))
        self.confirm_not_okay = tuple(map(re.compile, data.confirm_not_okay))
        self.patterns = [
            (category.id, level, re.compile(pattern.replace("~", data.gap)))
            for category in data.categories
            for level in Level
            for pattern in getattr(category, level.value)
        ]

    @classmethod
    def load(cls, path: Path) -> "Lexicon":
        return cls(LexiconData.model_validate(yaml.safe_load(path.read_text(encoding="utf-8"))))

    def category(self, id: str) -> Category:
        return self.categories[id]

    def match(self, text: str) -> EmergencyHit | None:
        text = compact(text)
        for idiom in self.idioms:
            text = idiom.sub("", text)
        hits = []
        order = {id: i for i, id in enumerate(self.categories)}
        for category, level, pattern in self.patterns:
            for match in pattern.finditer(text):
                effective = level
                if any(p.match(text[match.end():match.end() + 10]) for p in self.negations):
                    if level == Level.AMBIGUOUS:
                        continue
                    effective = Level.AMBIGUOUS
                hit = EmergencyHit(category, effective, pattern.pattern, match.group())
                hits.append(((0 if effective == Level.CERTAIN else 1, order[category]), hit))
        return min(hits, key=lambda pair: pair[0])[1] if hits else None

    def is_negative(self, text: str) -> bool:
        text = compact(text)
        if any(pattern.search(text) for pattern in self.confirm_not_okay):
            return False
        return any(pattern.search(text) for pattern in self.confirm_no)
