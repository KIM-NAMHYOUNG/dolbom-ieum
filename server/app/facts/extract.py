import json

from app.domain.models import Session, Speaker
from app.domain.registry import Registry
from app.facts.checks import ExtractionResult
from app.io.llm import LLM


def extract_facts(llm: LLM, registry: Registry, session: Session,
                  system_prompt: str) -> ExtractionResult:
    catalog = [{"domain": domain.id, "label": domain.label,
                "items": [item.model_dump(mode="json") for item in domain.items]}
               for domain in registry.values()]
    transcript = "\n".join(
        f"[{turn.index}] {'어르신' if turn.speaker == Speaker.ELDER else 'AI'}: {turn.text}"
        for turn in session.turns
    )
    user = "항목 목록:\n" + json.dumps(catalog, ensure_ascii=False) + "\n대화 기록:\n" + transcript
    return llm.structured(system_prompt, user, ExtractionResult)
