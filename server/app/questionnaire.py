"""Versioned project check-in questions with explicit, limited source attribution."""

from hashlib import sha256
import json
from pathlib import Path
from urllib.parse import urlsplit

from pydantic import Field, field_validator
import yaml

from app.domain.models import Strict
from app.domain.registry import Registry


class QuestionSource(Strict):
    id: str
    title: str
    publisher: str
    year: int = Field(ge=1900, le=2100)
    url: str

    @field_validator('url')
    @classmethod
    def public_link(cls, value):
        url = urlsplit(value)
        if url.scheme != 'https' or not url.hostname or url.username or url.password:
            raise ValueError('Sources require a public HTTPS URL')
        return value


class QuestionReference(Strict):
    source_id: str
    locator: str = Field(min_length=1)
    note: str = Field(min_length=1)


class ItemReferences(Strict):
    reference_kind: str = Field(min_length=1)
    refs: list[QuestionReference] = Field(min_length=1)


class StandardQuestion(Strict):
    id: str
    domain: str
    domain_label: str
    item: str
    label: str
    text: str
    period: str
    answer_format: str
    reference_kind: str
    refs: list[QuestionReference]


class QuestionBank(Strict):
    version: str
    notice: str
    sources: list[QuestionSource]
    questions: list[StandardQuestion]

    def by_text(self, text: str) -> StandardQuestion | None:
        return next((question for question in self.questions if question.text == text), None)


def load_question_bank(path: Path, registry: Registry) -> QuestionBank:
    raw = yaml.safe_load(path.read_text(encoding='utf-8'))
    sources = [QuestionSource.model_validate(source) for source in raw['sources']]
    source_ids = {source.id for source in sources}
    if len(source_ids) != len(sources):
        raise ValueError('Duplicate question source')
    references = {key:ItemReferences.model_validate(value) for key,value in raw['item_references'].items()}
    questions = []
    for domain in registry.values():
        items = {item.key:item for item in domain.items}
        for text,key in domain.question_items.items():
            metadata = references.get(f'{domain.id}.{key}')
            if metadata is None or any(ref.source_id not in source_ids for ref in metadata.refs):
                raise ValueError(f'Missing or invalid question references for {domain.id}.{key}')
            item = items[key]
            if item.kind == 'count':
                answer_format = f'{item.min}~{item.max}{item.unit} · 모르면 미확인'
            elif item.kind == 'scale':
                answer_format = ' / '.join(f'{value}: {label}' for value,label in item.anchors.items()) + ' · 모르면 미확인'
            elif item.kind == 'choice':
                answer_format = ' / '.join(item.options) + ' · 모르면 미확인'
            else:
                answer_format = '질문에 대한 예/아니요 또는 설명 · 모르면 미확인'
            period = ('오늘' if '오늘' in text else '어젯밤' if '어젯밤' in text else
                      '이번 주' if '이번 주' in text else '지난 안부 이후(요즘)')
            digest = sha256(text.encode('utf-8')).hexdigest()[:8].upper()
            questions.append(StandardQuestion(
                id=f'DBI-{domain.id.upper()}-{digest}', domain=domain.id,domain_label=domain.label,
                item=key,label=item.label,text=text,period=period,answer_format=answer_format,
                reference_kind=metadata.reference_kind,refs=metadata.refs,
            ))
    content = json.dumps({'questions':[question.model_dump(mode='json') for question in questions],
                         'sources':[source.model_dump(mode='json') for source in sources], 'notice':raw['notice']},
                        ensure_ascii=False,sort_keys=True)
    version_hash = sha256(content.encode('utf-8')).hexdigest()[:8]
    return QuestionBank(version=f"{raw['version']}.{version_hash}",notice=raw['notice'],sources=sources,questions=questions)
