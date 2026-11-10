import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from datetime import datetime, timezone
from uuid import uuid4
from time import perf_counter

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.security import HTTPBasic
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.api import router
from app.dialogue.phrasing import LLMPhraser, TemplatePhraser
from app.dialogue.service import CheckinService
from app.domain.registry import load_registry
from app.io.llm import LLM, build_llm
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard
from app.store import Store
from app.io import stt, tts
from app.settings import Settings

PROJECT_ROOT = Path(__file__).resolve().parents[2]
WEB_DIST = PROJECT_ROOT / "web" / "dist"


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=300)


def create_app(settings: Settings | None = None, llm: LLM | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI):
        config = settings if settings is not None else Settings.from_env()
        for name, providers, variable in (
            (config.stt_provider, stt.PROVIDERS, "STT_PROVIDER"),
            (config.tts_provider, tts.PROVIDERS, "TTS_PROVIDER"),
        ):
            if name not in providers:
                raise ValueError(f"Unknown {variable}: {name}")
        if "openai" in (config.stt_provider, config.tts_provider) and not config.openai_api_key:
            raise ValueError("OPENAI_API_KEY is required for the openai provider")
        application.state.settings = config
        application.state.registry = load_registry(PROJECT_ROOT / "data" / "domains.yaml")
        data = PROJECT_ROOT / "data"
        lexicon = Lexicon.load(data / "safety" / "lexicon.yaml")
        guard = OutputGuard.load(data / "safety" / "output_guard.yaml")
        dialogue_prompt = (data / "prompts" / "dialogue_system.md").read_text(encoding="utf-8")
        extract_prompt = (data / "prompts" / "extract_system.md").read_text(encoding="utf-8")
        language_model = llm if llm is not None else build_llm(config)
        template = TemplatePhraser(lexicon)
        phraser = (LLMPhraser(language_model, guard, template, dialogue_prompt)
                   if language_model is not None else template)
        application.state.store = Store.load(data / "plans")
        application.state.service = CheckinService(
            application.state.store, application.state.registry, lexicon, phraser,
            language_model, extract_prompt, config.max_silences,
            lambda: datetime.now(timezone.utc), lambda: str(uuid4()),
        )
        yield

    application = FastAPI(title="돌봄이음", lifespan=lifespan)
    application.include_router(router)
    basic = HTTPBasic(auto_error=False)

    @application.middleware("http")
    async def authenticate(request: Request, call_next):
        config: Settings = request.app.state.settings
        if request.method == "GET" and request.url.path == "/api/health":
            return await call_next(request)
        if not config.dev_no_auth:
            try:
                credentials = await basic(request)
            except HTTPException:
                credentials = None
            if credentials is None or not secrets.compare_digest(
                credentials.password.encode("utf-8"), (config.demo_passcode or "").encode("utf-8")
            ):
                return JSONResponse(
                    {"detail": "Invalid passcode"},
                    status_code=401,
                    headers={"WWW-Authenticate": 'Basic realm="DolbomIeum"'},
                )
        return await call_next(request)

    @application.get("/api/health")
    def health(request: Request):
        config: Settings = request.app.state.settings
        return {"ok": True, "stt": config.stt_provider, "tts": config.tts_provider, "llm": config.llm_provider}

    @application.post("/api/voice/transcribe")
    async def transcribe(request: Request, audio: UploadFile):
        config: Settings = request.app.state.settings
        try:
            content = await audio.read(config.max_audio_bytes + 1)
        finally:
            await audio.close()
        if len(content) > config.max_audio_bytes:
            raise HTTPException(status_code=413, detail="Audio exceeds MAX_AUDIO_BYTES")
        if not content:
            raise HTTPException(status_code=400, detail="Audio is empty")
        started = perf_counter()
        try:
            text = await run_in_threadpool(
                stt.PROVIDERS[config.stt_provider], content, audio.filename or "recording.webm", config
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail="STT provider failed") from exc
        return {"text": text, "provider": config.stt_provider, "ms": int((perf_counter() - started) * 1000)}

    @application.post("/api/voice/speak")
    def speak(request: Request, body: SpeechRequest):
        config: Settings = request.app.state.settings
        started = perf_counter()
        try:
            content, media_type = tts.PROVIDERS[config.tts_provider](body.text, config)
        except Exception as exc:
            raise HTTPException(status_code=502, detail="TTS provider failed") from exc
        return Response(
            content=content,
            media_type=media_type,
            headers={
                "X-Provider": config.tts_provider,
                "X-Elapsed-Ms": str(int((perf_counter() - started) * 1000)),
            },
        )

    if WEB_DIST.is_dir():
        @application.get("/{path:path}")
        def frontend(path: str):
            if path == "api" or path.startswith("api/"):
                raise HTTPException(status_code=404)
            asset = (WEB_DIST / path).resolve()
            if not asset.is_relative_to(WEB_DIST.resolve()):
                raise HTTPException(status_code=404)
            if asset.is_file():
                return FileResponse(asset)
            return FileResponse(WEB_DIST / "index.html")

    return application


app = create_app()
