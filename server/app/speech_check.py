"""Scores how well the app hears and understands a person's own words. The server keeps none of it."""

from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Request
from pydantic import StringConstraints
import yaml

from app.api import service
from app.domain.cer import cer
from app.domain.models import Strict

router = APIRouter(prefix="/api/speech-check", tags=["speech-check"])


class Prompt(Strict):
    id: str
    ask: str
    emergency: bool


class Answer(Strict):
    said: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    heard: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


def load_prompts(path: Path) -> list[Prompt]:
    return [Prompt.model_validate(row) for row in yaml.safe_load(path.read_text(encoding="utf-8"))["prompts"]]


@router.get("")
def read_prompts(request: Request):
    return request.app.state.speech_prompts


@router.post("")
def score(body: Answer, request: Request):
    checkin = service(request)
    # The call only ever sees what was heard, so that is what the emergency check gets.
    hit = checkin.lexicon.match(body.heard) or (
        checkin.ai_screen(body.heard) if body.heard and checkin.ai_screen else None)
    return {"cer": cer(body.said, body.heard), "caught": hit is not None}
