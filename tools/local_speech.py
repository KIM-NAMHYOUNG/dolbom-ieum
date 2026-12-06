"""Run an isolated Dolbom speech provider on this computer's loopback interface."""

import argparse
import io
import wave
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Lock
from typing import Annotated, Literal

import uvicorn
from fastapi import FastAPI, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, StringConstraints
from starlette.concurrency import run_in_threadpool

WHISPER_MODEL = "small"
QWEN_MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
QWEN_STYLE = "따뜻하고 차분한 목소리로, 한국어를 천천히 또박또박 읽어 주세요."
WINDOWS_MODEL = "windows-ko-KR"
SUPERTONIC_MODEL = "supertonic-3"
MAX_AUDIO_BYTES = 10 * 1024 * 1024


def balance_quiet_onset(samples, sample_rate: int = 16_000) -> bool:
    """Lift a quiet lead-in in place. Report when background noise may still mask it."""
    import numpy as np

    frame_size = sample_rate // 20  # 50 ms
    window = samples[:8 * sample_rate]
    if len(window) < 4 * frame_size:
        return False
    starts = np.arange(0, len(window), frame_size)
    rms = np.sqrt(np.add.reduceat(window * window, starts) / np.minimum(frame_size, len(window) - starts))
    loudest = rms.max()
    if loudest < 0.018:
        return False
    first_loud = int(np.argmax(rms >= loudest * 0.22))
    quiet = rms[:first_loud]
    # Skip an ordinary onset and leading silence or steady room noise.
    if len(quiet) < 4:
        return False
    floor = np.percentile(quiet, 10)
    if np.count_nonzero(quiet > max(0.00018, 1.55 * floor)) < 3:
        return False
    gains = np.clip((min(loudest, 0.1) / np.maximum(quiet, 1e-6)) ** 0.65, 1.0, 12.0)
    end = starts[first_loud]
    centers = np.append(starts[:first_loud] + frame_size // 2, end)
    gain = np.interp(np.arange(end), centers, np.append(gains, 1.0))
    np.clip(samples[:end] * gain, -1.0, 1.0, out=samples[:end])
    # Increasing gain also lifts background noise. A much louder suffix can then
    # be decoded confidently even though an earlier quiet word was lost.
    room = min(floor, np.percentile(rms, 10))
    early_level = np.percentile(quiet, 85)
    return bool(room >= 0.0005 and early_level < room * 3 and loudest > early_level * 12)


class SpeechRequest(BaseModel):
    input: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    model: str | None = None
    voice: str = "sohee"
    language: str = "Korean"
    instructions: str | None = QWEN_STYLE
    response_format: Literal["wav"] = "wav"
    speed: Literal[1] = 1


def load_whisper(model: str, allow_download: bool, device: str = "cpu", compute_type: str = "auto"):
    import ctranslate2
    import numpy as np
    from faster_whisper import WhisperModel
    from faster_whisper.utils import download_model
    from faster_whisper.vad import get_speech_timestamps

    if device == "auto":
        device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
    if device == "cuda" and ctranslate2.get_cuda_device_count() == 0:
        raise RuntimeError("CUDA STT was requested, but CTranslate2 cannot see a GPU. Select --stt-device cpu explicitly to use CPU.")
    if compute_type == "auto":
        compute_type = "float16" if device == "cuda" else "int8"
    if compute_type not in ctranslate2.get_supported_compute_types(device):
        raise RuntimeError(f"STT compute type {compute_type!r} is not supported on {device!r}")
    snapshot = Path(model)
    if not snapshot.is_dir():
        snapshot = Path(download_model(model, local_files_only=not allow_download))
    # Older converted snapshots can lack a tokenizer, causing an implicit Hub lookup.
    if not (snapshot / "tokenizer.json").is_file():
        raise RuntimeError("The cached Whisper model must include tokenizer.json")
    engine = WhisperModel(str(snapshot), device=device, compute_type=compute_type)
    # Silence filtered by Silero never reaches Whisper. Warm the decoder and
    # the independent ONNX speech detector before advertising readiness.
    silence = np.zeros(4000, dtype=np.float32)
    segments, _ = engine.transcribe(
        silence, language="ko", task="transcribe",
        beam_size=1, vad_filter=False, condition_on_previous_text=False, max_new_tokens=1,
    )
    list(segments)
    get_speech_timestamps(silence)
    return engine


def load_qwen(model: str, allow_download: bool, device: str):
    import torch
    from huggingface_hub import snapshot_download
    from qwen_tts import Qwen3TTSModel

    target = torch.device(device)
    if target.type == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("The CUDA-enabled PyTorch runtime cannot see a GPU")
    snapshot = Path(model)
    if not snapshot.is_dir():
        snapshot = Path(snapshot_download(model, local_files_only=not allow_download))
    return Qwen3TTSModel.from_pretrained(
        str(snapshot), device_map=device,
        dtype=torch.float32 if target.type == "cpu" else torch.bfloat16,
        attn_implementation="sdpa", local_files_only=True,
    )


def load_supertonic(directory: Path):
    from supertonic import TTS

    return TTS(model=SUPERTONIC_MODEL, model_dir=directory, auto_download=False,
               intra_op_num_threads=4, inter_op_num_threads=1)


def find_windows_voice() -> str:
    import winreg

    tokens = r"SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens"
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, tokens) as registry:
        for index in range(winreg.QueryInfoKey(registry)[0]):
            name = winreg.EnumKey(registry, index)
            if "_kokr_" in name.lower():
                return rf"HKEY_LOCAL_MACHINE\{tokens}\{name}"
    raise RuntimeError("No Windows Korean speech voice is installed")


def windows_speech(text: str, token_id: str) -> bytes:
    import pythoncom
    from win32com.client import Dispatch

    pythoncom.CoInitialize()
    try:
        speaker = Dispatch("SAPI.SpVoice")
        token = Dispatch("SAPI.SpObjectToken")
        token.SetId(token_id)
        speaker.Voice = token
        speaker.Rate = -1
        stream = Dispatch("SAPI.SpMemoryStream")
        stream.Format.Type = 22  # SAPI 22.05 kHz, 16-bit mono PCM.
        speaker.AudioOutputStream = stream
        speaker.Speak(text, 16)  # Treat the input as plain text.
        pcm = bytes(stream.GetData())
    finally:
        pythoncom.CoUninitialize()
    with io.BytesIO() as buffer:
        with wave.open(buffer, "wb") as output:
            output.setparams((1, 2, 22050, 0, "NONE", "not compressed"))
            output.writeframes(pcm)
        return buffer.getvalue()


def create_app(
    service: Literal["stt", "tts"], model: str, *, allow_download: bool = False,
    device: str = "cuda:0", served_model: str | None = None, windows_voice: bool = False,
    supertonic_dir: Path | None = None,
    stt_device: Literal["cpu", "cuda", "auto"] = "cpu", stt_compute_type: str = "auto",
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if service == "stt":
            app.state.engine = await run_in_threadpool(load_whisper, model, allow_download, stt_device, stt_compute_type)
        elif windows_voice:
            app.state.engine = find_windows_voice()
        elif supertonic_dir is not None:
            app.state.engine = await run_in_threadpool(load_supertonic, supertonic_dir)
        else:
            app.state.engine = await run_in_threadpool(load_qwen, model, allow_download, device)
        yield

    app = FastAPI(title="Dolbom Local Speech", lifespan=lifespan)
    inference_lock = Lock()

    @app.get("/health")
    def health(request: Request):
        if service == "stt":
            engine = request.app.state.engine.model
            return {"status": "ok", "service": service, "model": served_model or model,
                    "device": engine.device, "compute_type": engine.compute_type}
        return {"status": "ok", "service": service, "model": served_model or model}

    if service == "stt":
        @app.post("/inference")
        def transcribe(
            request: Request, file: UploadFile,
            language: Annotated[Literal["ko"], Form()] = "ko",
            response_format: Annotated[Literal["json"], Form()] = "json",
        ):
            try:
                audio = file.file.read(MAX_AUDIO_BYTES + 1)
            finally:
                file.file.close()
            if not audio:
                raise HTTPException(400, "Audio is empty")
            if len(audio) > MAX_AUDIO_BYTES:
                raise HTTPException(413, "Audio is too large")
            try:
                from faster_whisper.audio import decode_audio

                with io.BytesIO(audio) as source, inference_lock:
                    samples = decode_audio(source)
                    masked_onset = balance_quiet_onset(samples)
                    segments, _ = request.app.state.engine.transcribe(
                        samples, language=language, task="transcribe", beam_size=3,
                        vad_filter=True, condition_on_previous_text=False,
                    )
                    segments = list(segments)
                    text = "".join(segment.text for segment in segments).strip()
                    # Model scores are warning signals, not calibrated probabilities.
                    needs_review = bool(text) and (masked_onset or any(
                        segment.avg_logprob <= -0.70 or segment.no_speech_prob >= 0.60 or segment.temperature >= 0.4
                        for segment in segments if segment.text.strip()
                    ))
            except Exception as exc:
                raise HTTPException(422, "Audio transcription failed") from exc
            return {"text": text, "needs_review": needs_review}
    else:
        @app.post("/v1/audio/speech")
        def speak(request: Request, body: SpeechRequest):
            if body.model is not None and body.model != (served_model or model):
                raise HTTPException(404, "Unknown speech model")
            if body.language.lower() not in ("korean", "ko"):
                raise HTTPException(422, "Specify Korean for this speech provider")
            engine = request.app.state.engine
            if supertonic_dir is not None and body.voice not in engine.voice_style_names:
                raise HTTPException(422, "Unknown Supertonic voice")
            try:
                with inference_lock:
                    if windows_voice:
                        audio = windows_speech(body.input, request.app.state.engine)
                        return Response(content=audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})
                    import soundfile

                    if supertonic_dir is not None:
                        style = engine.get_voice_style(body.voice)
                        waves, _ = engine.synthesize(body.input, voice_style=style, lang="ko",
                                                     total_steps=8, speed=1.0)
                        sample_rate = engine.sample_rate
                    else:
                        waves, sample_rate = engine.generate_custom_voice(
                            text=body.input, language="Korean", speaker=body.voice,
                            instruct=body.instructions or "", max_new_tokens=2048,
                        )
                if len(waves) != 1 or len(waves[0]) == 0:
                    raise ValueError("No speech samples returned")
                with io.BytesIO() as destination:
                    soundfile.write(destination, waves[0], sample_rate, format="WAV", subtype="PCM_16")
                    audio = destination.getvalue()
            except Exception as exc:
                raise HTTPException(422, "Speech synthesis failed") from exc
            return Response(content=audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("service", choices=("stt", "tts"))
    parser.add_argument("--port", type=int, help="Defaults to 8179 for STT or 8091 for TTS.")
    parser.add_argument("--model", help="Model ID or local snapshot directory.")
    parser.add_argument("--served-model", help="Model name reported by STT health or accepted by TTS when loading a local snapshot.")
    parser.add_argument("--allow-download", action="store_true", help="Fetch missing model files from Hugging Face.")
    parser.add_argument("--device", default="cuda:0", help="PyTorch device for TTS.")
    parser.add_argument("--stt-device", choices=("cpu", "cuda", "auto"), default="cpu",
                        help="CTranslate2 STT device. CPU is the default; auto reports the selected device in /health.")
    parser.add_argument("--stt-compute-type", default="auto",
                        choices=("auto", "float16", "int8_float16", "int8", "float32", "bfloat16", "int8_bfloat16"),
                        help="STT precision. auto selects float16 for CUDA and int8 for CPU.")
    engines = parser.add_mutually_exclusive_group()
    engines.add_argument("--windows-voice", action="store_true", help="Use the installed local Windows Korean voice for TTS.")
    engines.add_argument("--supertonic-dir", type=Path, help="Load the local Supertonic-3 neural voice model directory.")
    args = parser.parse_args()
    if (args.windows_voice or args.supertonic_dir) and args.service != "tts":
        parser.error("Speech synthesis engines are available only for TTS")
    tts_model = SUPERTONIC_MODEL if args.supertonic_dir else QWEN_MODEL
    defaults = {"stt": WHISPER_MODEL, "tts": WINDOWS_MODEL if args.windows_voice else tts_model}
    model = args.model or defaults[args.service]
    port = args.port if args.port is not None else (8179 if args.service == "stt" else 8091)
    if not 1 <= port <= 65535:
        parser.error("--port must be between 1 and 65535")
    app = create_app(
        args.service, model, allow_download=args.allow_download,
        device=args.device, served_model=args.served_model, windows_voice=args.windows_voice,
        supertonic_dir=args.supertonic_dir,
        stt_device=args.stt_device, stt_compute_type=args.stt_compute_type,
    )
    uvicorn.run(app, host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
