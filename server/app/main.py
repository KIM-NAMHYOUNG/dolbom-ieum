import re
import secrets
import asyncio
import httpx
from contextlib import ExitStack, asynccontextmanager
from pathlib import Path
from datetime import datetime, timezone
from uuid import uuid4
from time import perf_counter

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.security import HTTPBasic
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.background import BackgroundTask

from app.api import router
from app.demo import seed_demo_records
from app.demo_api import router as demo_router
from app.demo_runtime import DemoRuntime, DemoRuntimeMiddleware
from app.dialogue.listening import Listener, claude_reader
from app.dialogue.phrasing import LLMPhraser, TemplatePhraser
from app.dialogue.machine import Say, SayKind
from app.dialogue.natural_fastpath import fast_acknowledgment_texts
from app.dialogue.service import CheckinService
from app.domain.registry import load_registry
from app.domain.welfare import WelfareCatalog
from app.draft_api import router as draft_router
from app.draft_store import DraftStore
from app.drafts import DraftService
from app.meeting_api import router as meeting_router
from app.meeting_store import MeetingStore
from app.meetings import MeetingService
from app.fact_review import router as fact_review_router
from app.interview_review import router as interview_review_router
from app.client_api import router as client_router
from app.care_process import CareProcessStore, load_samples, router as care_process_router
from app.visits import router as visit_router
from app.welfare_api import router as welfare_router
from app.client_plans import ClientPlanService
from app.plan_store import PlanStore
from app.io.llm import LLM, build_llm
from app.io.speech_cache import (EphemeralSpeechCache, PersistentCatalogAudio, SpeechCache, catalog_speech_texts,
                                 persistable_speech_texts, warm_selected_speech)
from hashlib import sha256
from app.speech_check import load_prompts, router as speech_check_router
from app.safety.ai_screen import AIScreen, claude_judge
from app.safety.emergency import Lexicon
from app.safety.output_guard import OutputGuard
from app.store import Store
from app.session_store import SessionDatabase
from app.io import stt, tts
from app.settings import LOCAL_TTS_MODEL, LOCAL_TTS_URL, Settings
from app.rate_limit import ApiRateLimiter
from app.call_api import router as call_router
from app.call_store import CallStore
from app.telephony import CallService
from app.questionnaire import load_question_bank

PROJECT_ROOT = Path(__file__).resolve().parents[2]
WEB_DIST = PROJECT_ROOT / "web" / "dist"
# Any of these can carry or raise an alert. Starting a conversation stays limited, which bounds them.
CONVERSATION_TURN = re.compile(r"/api/(?:sessions|calls)/[^/]+/(?:reply|no-response|end|missed|decline)"
                               r"|/api/visits/[^/]+/(?:answers/\d+|emergency|finish)")


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=300)
    prepared_id: str | None = Field(default=None, max_length=128)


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
        application.state.rate_limiter = ApiRateLimiter(config.requests_per_minute)
        application.state.voice_rate_limiter = ApiRateLimiter(config.requests_per_minute)
        application.state.registry = load_registry(PROJECT_ROOT / "data" / "domains.yaml")
        data = PROJECT_ROOT / "data"
        application.state.question_bank = load_question_bank(data / "question-references.yaml", application.state.registry)
        lexicon = Lexicon.load(data / "safety" / "lexicon.yaml")
        claude = dict(api_key=config.emergency_ai_api_key, base_url=config.emergency_ai_base_url,
                      model=config.emergency_ai_model, timeout_s=config.emergency_ai_timeout_s)
        ai_screen = AIScreen(claude_judge(
            categories=tuple(lexicon.categories),
            prompt=(data / "prompts" / "emergency_screen_system.md").read_text(encoding="utf-8").strip(), **claude,
        ), config.emergency_ai_timeout_s) if config.emergency_ai else None
        welfare = WelfareCatalog.load(data / "welfare.yaml")
        application.state.speech_prompts = load_prompts(data / "speech_check.yaml")
        guard = OutputGuard.load(data / "safety" / "output_guard.yaml")
        listener = Listener(claude_reader(
            prompt=(data / "prompts" / "listen_system.md").read_text(encoding="utf-8").strip(), guard=guard, **claude,
        ), config.emergency_ai_timeout_s, application.state.registry) if config.listen_ai else None
        dialogue_prompt = (data / "prompts" / "dialogue_system.md").read_text(encoding="utf-8")
        extract_prompt = (data / "prompts" / "extract_system.md").read_text(encoding="utf-8")
        language_model = llm if llm is not None else build_llm(config)
        dialogue_model = llm if llm is not None else build_llm(config, purpose="dialogue")
        template = TemplatePhraser(lexicon)
        registry = application.state.registry
        fixed_speech = persistable_speech_texts(registry, lexicon, welfare)
        persistent_audio = PersistentCatalogAudio.for_settings(config, PROJECT_ROOT / ".cache" / "catalog-audio.sqlite3",
                                                              fixed_speech)
        catalog_questions = catalog_speech_texts(registry)
        fixed_speech.update(f"{ack} {question}" for ack in fast_acknowledgment_texts()
                            for question in catalog_questions)
        application.state.speech_cache = SpeechCache(fixed_speech, persistent=persistent_audio)
        application.state.prepared_speech = EphemeralSpeechCache()
        phraser = (LLMPhraser(dialogue_model, guard, template, dialogue_prompt, application.state.registry)
                   if dialogue_model is not None else template)
        loop = asyncio.get_running_loop()
        warm_tasks: dict[str, asyncio.Task] = {}
        application.state.tts_http = (httpx.Client(timeout=config.tts_timeout_s, trust_env=False, follow_redirects=False)
                                      if config.tts_provider == 'openai_compat' else None)
        application.state.tts_async_http = (httpx.AsyncClient(timeout=config.tts_timeout_s, trust_env=False, follow_redirects=False)
                                            if config.tts_provider == 'openai_compat' else None)

        async def warm_prepared(token, spoken):
            for text, source in spoken:
                # Long model generation is already past the silence overlap; use normal streaming there.
                if source == "llm":
                    continue
                try:
                    content, media_type = await run_in_threadpool(generate_speech, text)
                    application.state.prepared_speech.put_prepared(token, text, content, media_type)
                except Exception:
                    pass  # Normal playback remains available on a prefetch failure.

        def schedule_prepared(token, spoken):
            def schedule():
                if len(warm_tasks) >= 2 or token in warm_tasks:
                    return
                task = asyncio.create_task(warm_prepared(token, spoken))
                warm_tasks[token] = task
                task.add_done_callback(lambda _: warm_tasks.pop(token, None))
            loop.call_soon_threadsafe(schedule)

        def cancel_prepared(token):
            def cancel():
                task = warm_tasks.get(token)
                if task:
                    task.cancel()
                application.state.prepared_speech.discard(token)
            loop.call_soon_threadsafe(cancel)
        application.state.cancel_prepared_speech = cancel_prepared

        def synthesize(text):
            provider = tts.PROVIDERS[config.tts_provider]
            return (provider(text, config, client=application.state.tts_http)
                    if provider is tts.openai_compat else provider(text, config))

        def generate_speech(text):
            return application.state.speech_cache.get_or_generate(text, synthesize)

        application.state.generate_speech = generate_speech

        def schedule_catalog(texts):
            if config.tts_provider != 'openai_compat':
                return
            key = 'catalog:' + sha256('\n'.join(texts).encode('utf-8')).hexdigest()
            async def generate(text):
                return await run_in_threadpool(generate_speech, text)
            def schedule():
                if len(warm_tasks) >= 2 or key in warm_tasks:
                    return
                task = asyncio.create_task(warm_selected_speech(application.state.speech_cache, texts, generate, limit=3))
                warm_tasks[key] = task
                task.add_done_callback(lambda _: warm_tasks.pop(key, None))
            loop.call_soon_threadsafe(schedule)
        with ExitStack() as resources:
            if ai_screen is not None:
                resources.callback(ai_screen.close)
            if listener is not None:
                resources.callback(listener.close)
            if application.state.tts_http is not None:
                resources.callback(application.state.tts_http.close)
            def build_workspace(session_path, draft_path, day):
                with ExitStack() as building:
                    session_database = SessionDatabase(session_path) if session_path is not None else None
                    if session_database is not None:
                        building.callback(session_database.close)
                    store = Store.load(data / "plans", session_database)
                    plans_database = PlanStore(session_database.engine if session_database is not None else None)
                    building.callback(plans_database.close)
                    store.plans = plans_database.overlay(store.plans)
                    clientplans = ClientPlanService(store, plans_database, application.state.registry)
                    if config.demo_records:
                        seed_demo_records(store, application.state.registry, data, today=day)
                        with store.lock:
                            store.persist(*store.sessions)
                    clock = lambda: datetime.now(timezone.utc)
                    new_id = lambda: f"demo-{uuid4()}" if config.demo_records else str(uuid4())
                    checkin = CheckinService(
                        store, application.state.registry, lexicon, phraser,
                        language_model, extract_prompt, config.max_silences, clock, new_id,
                        prepared_wait_s=config.llm_timeout_s + 0.5, on_prepared=schedule_prepared,
                        question_bank=application.state.question_bank,
                        on_prompt=schedule_catalog, ai_screen=ai_screen, listener=listener, welfare=welfare,
                    )
                    calls_database = CallStore(session_database.engine if session_database is not None else None)
                    building.callback(calls_database.close)
                    calls = CallService(checkin, calls_database, clock, new_id, demo_enabled=config.demo_records)
                    database = DraftStore(draft_path)
                    building.callback(database.close)
                    care_process = CareProcessStore(session_database.engine if session_database is not None else None,
                                                    load_samples(data / "demo" / "care_process.yaml"))
                    building.callback(care_process.close)
                    draft_service = DraftService(store, database, application.state.registry, clock, new_id)
                    meeting_service = MeetingService(draft_service, MeetingStore(database), clock, new_id)
                    bundle = {"store": store, "clientplan_service": clientplans, "service": checkin,
                              "draft_service": draft_service, "meeting_service": meeting_service,
                              "call_service": calls, "care_process": care_process}
                    # Older workspaces stay open until shutdown, including response/background users.
                    resources.callback(building.pop_all().close)
                    return bundle

            def publish_workspace(bundle):
                for key, value in bundle.items():
                    setattr(application.state, key, value)

            application.state.demo_runtime = DemoRuntime(
                config, PROJECT_ROOT, build_workspace, publish_workspace,
            )
            try:
                if config.tts_base_url == LOCAL_TTS_URL and config.tts_model == LOCAL_TTS_MODEL:
                    schedule_catalog((template.phrase(Say(SayKind.GREETING), []).text,))
                yield
            finally:
                for task in list(warm_tasks.values()):
                    task.cancel()
                await asyncio.gather(*list(warm_tasks.values()), return_exceptions=True)
                application.state.prepared_speech.clear()
                if application.state.tts_async_http is not None:
                    await application.state.tts_async_http.aclose()

    application = FastAPI(title="돌봄이음", lifespan=lifespan)
    application.include_router(router)
    application.include_router(draft_router)
    application.include_router(meeting_router)
    application.include_router(fact_review_router)
    application.include_router(interview_review_router)
    application.include_router(client_router)
    application.include_router(demo_router)
    application.include_router(call_router)
    application.include_router(visit_router)
    application.include_router(welfare_router)
    application.include_router(speech_check_router)
    application.include_router(care_process_router)
    application.add_middleware(DemoRuntimeMiddleware)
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
        path = request.url.path
        if (path.startswith("/api/") and request.method in ("POST", "PATCH", "DELETE", "PUT")
                and not CONVERSATION_TURN.fullmatch(path)):
            state = request.app.state
            limiter = state.voice_rate_limiter if path.startswith("/api/voice/") else state.rate_limiter
            retry_after = limiter.check()
            if retry_after:
                return JSONResponse({"detail": "요청이 많아요. 잠시 후 다시 시도해 주세요."}, status_code=429,
                                    headers={"Retry-After": str(retry_after), "Cache-Control": "no-store"})
        return await call_next(request)

    @application.get("/api/health")
    def health(request: Request):
        config: Settings = request.app.state.settings
        return {"ok": True, "stt": config.stt_provider, "tts": config.tts_provider, "llm": config.llm_provider,
                "emergency_ai": config.emergency_ai_model if config.emergency_ai else "none",
                "listen_ai": config.emergency_ai_model if config.listen_ai else "none"}

    @application.get("/api/questionnaire")
    def questionnaire(request: Request):
        return request.app.state.question_bank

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
            result = await run_in_threadpool(
                stt.transcribe, content, audio.filename or "recording.webm", config,
                content_type=audio.content_type,
            )
        except httpx.ConnectError as exc:
            raise HTTPException(status_code=503, detail="음성 인식 서버 연결을 확인해 주세요.") from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail="STT provider failed") from exc
        return {"text": result.text, "needs_review": result.needs_review,
                "provider": config.stt_provider, "ms": int((perf_counter() - started) * 1000)}

    @application.post("/api/voice/speak")
    def speak(request: Request, body: SpeechRequest):
        config: Settings = request.app.state.settings
        started = perf_counter()
        try:
            cached = request.app.state.prepared_speech.get_prepared(body.prepared_id, body.text) if body.prepared_id else None
            content, media_type = cached or request.app.state.generate_speech(body.text)
        except httpx.ConnectError as exc:
            raise HTTPException(status_code=503, detail="목소리 재생 서버 연결을 확인해 주세요.") from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail="TTS provider failed") from exc
        return Response(
            content=content,
            media_type=media_type,
            headers={
                "X-Provider": config.tts_provider,
                "X-Elapsed-Ms": str(int((perf_counter() - started) * 1000)),
                "Cache-Control": "no-store",
            },
        )

    @application.post("/api/voice/stream")
    async def stream_speech(request: Request, body: SpeechRequest):
        config: Settings = request.app.state.settings
        if not config.streams_speech:
            raise HTTPException(415, "Progressive speech is unavailable for this provider")
        started = perf_counter()
        cache: SpeechCache = request.app.state.speech_cache
        cached = request.app.state.prepared_speech.get_prepared(body.prepared_id, body.text) if body.prepared_id else None
        cached = cached or cache.get(body.text)
        if cached:
            return Response(cached[0], media_type=cached[1], headers={
                "Cache-Control": "no-store", "X-Provider": config.tts_provider,
                "X-Elapsed-Ms": "0", "X-Audio-Streaming": "1",
            })
        source = tts.stream_compatible(body.text, config, client=request.app.state.tts_async_http)
        try:
            first = await anext(source)
        except Exception as exc:
            await source.aclose()
            raise HTTPException(502, "TTS provider failed") from exc

        async def close_source():
            await source.aclose()

        async def audio_chunks():
            buffer = bytearray() if body.text in cache.fixed_texts else None
            try:
                if buffer is not None:
                    buffer.extend(first)
                yield first
                async for chunk in source:
                    if buffer is not None:
                        buffer.extend(chunk)
                    yield chunk
                if buffer is not None:
                    cache.put(body.text, bytes(buffer), "audio/mpeg")
            finally:
                await close_source()

        return StreamingResponse(audio_chunks(), media_type="audio/mpeg", background=BackgroundTask(close_source), headers={
            "Cache-Control": "no-store", "X-Provider": config.tts_provider,
            "X-Elapsed-Ms": str(int((perf_counter() - started) * 1000)),
            "X-Audio-Streaming": "1", "X-Accel-Buffering": "no",
        })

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
            # Assets have hashed names. Without this, a browser keeps opening the previous build.
            return FileResponse(WEB_DIST / "index.html", headers={"Cache-Control": "no-cache"})

    return application


app = create_app()
