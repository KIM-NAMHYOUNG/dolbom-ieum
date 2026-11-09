import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from time import perf_counter

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.security import HTTPBasic
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.domain.registry import load_plan, load_registry
from app.io import stt, tts
from app.settings import Settings

PROJECT_ROOT = Path(__file__).resolve().parents[2]
WEB_DIST = PROJECT_ROOT / "web" / "dist"


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=300)


def create_app(settings: Settings | None = None) -> FastAPI:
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
        application.state.plan = load_plan(PROJECT_ROOT / "data" / "plans" / "c001.json")
        yield

    application = FastAPI(title="돌봄이음", lifespan=lifespan)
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
        return {"ok": True, "stt": config.stt_provider, "tts": config.tts_provider}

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
