# 돌봄이음

최신 통화·대상자·면담 기록 화면을 시연하려면 인수인계 문서의 설치 및 시연 자료 추가 절차를 따라가세요. [인수인계 문서](docs/handoff.md) · [전달용 PDF](docs/dolbom-handoff.pdf)

통합돌봄 대상 어르신과 태블릿으로 음성 안부를 나누고, 대화에서 확인된 사실만 담당자용 모니터링 기록 초안과 위험 신호 알림으로 정리하는 시제품이다. 지금은 M1 단계다. 주요 화면은 이렇다.

- 어르신 안부(`#/checkin`)는 텍스트로 안부 대화를 한 번 끝까지 한다. 응급 표현을 대화 중에 감지한다.
- 담당자 화면(`#/staff`)은 대화에서 뽑은 사실, 알림, 근거 발화를 보여준다.
- 음성 시험(`#/voice`)은 녹음, 인식, 재생이 한 바퀴 도는지 본다.
- 대면 면담(`#/visit`)은 AI 통화가 불편한 분께 봉사자나 안내원이 직접 묻고 적는 화면이다. 같은 질문, 같은 응급 사전, 같은 검토를 쓴다.
- 돌봄 과정(`#/process`)은 신청부터 모니터링까지의 날짜와 기한, 알아봐 달라고 하신 복지를 보여준다. 처음 보이는 날짜는 가상이다(`data/demo/care_process.yaml`).

안부 끝에는 복지 서비스를 하루에 하나씩 알린다. 내용은 `data/welfare.yaml`에서 고친다. 지원계획의 중점 영역과 맞는 것을 먼저 고르고, 이미 받는 서비스는 뺀다.

대화 LLM은 OpenAI 호환 주소로 부르는 오픈소스 모델이다. 응급 확인, 말 알아듣기, 대화 정리에는 대회에서 지원받은 Claude를 켤 수 있고, 기본은 꺼져 있다(`docs/decisions.md`).

이 시제품은 감독 하 시연과 모의 데이터 시험에만 쓴다. 실제 어르신의 돌봄 판단에 쓰지 않고, 알림은 누구에게도 연락하지 않는다. 실제 개인정보를 넣지 않는다.

## 처음 실행하기

필요한 것은 [uv](https://docs.astral.sh/uv/)와 Node.js 22 이상이다.

```bash
uv sync
```

```bash
cd web && npm ci && cd ..
```

```bash
make build
```

```bash
DEV_NO_AUTH=1 make dev-server
```

브라우저에서 `http://localhost:8000`을 연다. 아무것도 설정하지 않아도 이렇게 돈다.

- LLM 없이 돈다. 질문은 `data/domains.yaml`의 문장을 그대로 쓴다.
- 응급 감지와 담당자 화면은 그대로 쓸 수 있다.
- 사실 추출은 건너뛰었다고 화면에 나온다.
- 음성은 로컬 인식 서버와 음성 합성 서버를 사용한다. Windows에서는 아래 실행기로 두 서버와 앱을 함께 시작할 수 있다.

화면을 고치면서 바로 보려면 서버를 띄운 채로 다른 터미널에서 `make dev-web`을 실행하고 `http://localhost:5173`을 연다.

## LLM 연결하기

GPU 서버의 vLLM이나 개발용 컴퓨터의 Ollama처럼 OpenAI 호환 주소를 주는 서버면 된다. `.env`에 아래 세 값을 넣고 서버를 다시 띄운다.

| 변수 | 예 |
| --- | --- |
| `LLM_PROVIDER` | `openai_compat` |
| `LLM_BASE_URL` | `http://127.0.0.1:11434/v1` |
| `LLM_MODEL` | 그 서버에 올린 모델 이름 |

LLM이 붙으면 질문 앞에 짧은 공감 한마디가 붙고, 안부가 끝난 뒤 사실 추출이 돈다. 응급 안내문과 확인 질문은 LLM과 상관없이 `data/safety/lexicon.yaml`의 고정 문장이다. LLM이 만든 문장에 약 용량, 복약 변경, 병명 추측이 섞이면 버리고 원래 질문을 쓴다(`data/safety/output_guard.yaml`).

안부가 끝난 뒤의 사실 추출만 Claude에 맡길 수도 있다. `LLM_PROVIDER=claude`와 `LLM_API_KEY`를 넣는다. `LLM_BASE_URL`과 `LLM_MODEL`을 비우면 모노라우터의 `claude-haiku-5-5`를 쓴다. 통화 중에는 쓰지 않는다. 켜면 대화 전체가 글로 외부에 나간다. 전화번호, 주소, 스스로 밝힌 이름은 가리지만 빠짐없이 가리지는 못한다. 가상 자료로만 쓴다.

## AI 응급 확인 켜기

응급 표현 사전이 먼저 본다. 사전에 안 걸린 말만 Claude가 뜻을 보고, 의심되면 통화를 끊지 않고 확인 질문을 한다. 확인 질문의 대답은 사전만으로 판단한다.

| 변수 | 값 |
| --- | --- |
| `EMERGENCY_AI` | `1`이면 켠다. 기본은 `0` |
| `EMERGENCY_AI_API_KEY` | 모노라우터 키. 켰는데 비어 있으면 서버가 시작하지 않는다 |
| `EMERGENCY_AI_BASE_URL` | 비우면 모노라우터 주소 |
| `EMERGENCY_AI_MODEL` | 비우면 `claude-haiku-5-5` |
| `EMERGENCY_AI_TIMEOUT_S` | 답을 기다리는 시간. 기본 `3`초 |

- 시간 안에 답이 없거나 오류가 나면 사전만으로 대화를 이어 간다. 서버 로그에 `AI emergency check skipped`가 남는다. 어르신 말은 로그에 남기지 않는다.
- 켜면 사전에 안 걸린 어르신 답변이 한마디씩 글로 외부에 나간다. 음성은 보내지 않는다. 전화번호, 주소, 스스로 밝힌 이름은 가리지만 빠짐없이 가리지는 못한다. 가상 자료로만 쓴다.
- 켜졌는지는 `/api/health`의 `emergency_ai`로 본다.

## 말 알아듣기 켜기

`LISTEN_AI=1`이면 어르신이 질문을 어떻게 받았는지 Claude가 고르고, 짧은 맞장구를 쓴다. 응급 확인과 동시에 부른다. `EMERGENCY_AI=1`이어야 켜지고, 키와 주소와 기다리는 시간도 같이 쓴다. 기본은 `0`이다.

| 어르신 말 | 하는 말 |
| --- | --- |
| 대답 | 맞장구 한마디 뒤에 다음 질문 |
| 딴 이야기 | 맞장구 뒤에 같은 질문을 한 번 더 |
| 약, 병, 날씨 등을 물음 | 답하기 어렵다고 하고 담당자 화면의 면담 기록에 남긴다 |
| 누구냐고 물음 | 인공지능이라고 밝히고, 돈이나 비밀번호를 묻지 않는다고 한다 |
| 못 들음 | 같은 질문을 한 번 더 |
| 끊고 싶어 함 | 인사하고 끝낸다 |

- 맞장구 말고는 모두 정해 둔 문장이다(`server/app/dialogue/phrasing.py`). 맞장구는 한 문장만 쓰고, 질문이나 조언, 약 이야기가 섞이면 버린다.
- 같은 질문은 한 번만 다시 한다. Claude가 답하지 않으면 예전처럼 다음 질문으로 넘어간다.
- 켜면 방금 한 질문과 어르신 답변이 글로 외부에 나간다. 가리는 범위는 응급 확인과 같다. 가상 자료로만 쓴다.
- 질문과 정해 둔 문장은 미리 만든 음성을 이어 붙이고, 맞장구만 그 자리에서 합성한다.

## 실제 음성으로 시험하기

Windows에서는 위의 웹 빌드와 `uv sync`를 마친 뒤 다음 명령으로 음성 환경과 모델을 한 번 준비한다. 질문은 Supertonic-3의 한국어 F3 목소리로 이 컴퓨터에서 합성한다.

```powershell
uv venv --python 3.12 .cache/local-speech-env
uv pip install --python .cache/local-speech-env/Scripts/python.exe faster-whisper fastapi uvicorn python-multipart pywin32 "supertonic==1.3.1" soundfile
.\.cache\local-speech-env\Scripts\python.exe -c "from faster_whisper.utils import download_model; download_model('large-v3-turbo', output_dir='.cache/whisper-large-v3-turbo-ct2')"
.\.cache\local-speech-env\Scripts\python.exe -c "from huggingface_hub import snapshot_download; snapshot_download('supertone-oss-archive/supertonic-3', revision='aafc6e32416a594460b32413efc49d7fe4ce6d46', local_dir='.cache/supertonic3', allow_patterns=['onnx/*','voice_styles/*.json','LICENSE*','README*'])"
```

모델을 준비한 컴퓨터에서는 저장소 루트에서 아래 명령으로 실행한다. `http://127.0.0.1:8030/#/call`을 열고 통화에서 마이크 권한을 허용한다.

```powershell
.\tools\run_voice_demo.ps1 -SttModel large-v3-turbo
```

실행기는 faster-whisper 인식 서버(8179)와 Supertonic 합성 서버(8094)를 확인한다. 이미 실행 중인 서버는 그대로 사용한다. GPU용 CUDA와 cuDNN을 준비하지 않은 컴퓨터는 `-SttDevice cpu`를 추가한다. 음성 서버만 띄우려면 `-HelpersOnly`를 추가한다. Windows 한국어 음성 팩을 대신 사용하려면 `-TtsEngine windows`를 지정한다. 오류 로그는 `.cache/speech-포트번호.err.log`에서 확인한다. 고정된 인식 결과와 무음 WAV가 필요한 자동 테스트에서는 `STT_PROVIDER=fake`, `TTS_PROVIDER=fake`를 명시한다.

Supertonic으로 처음 실행할 때 기본 질문과 고정 안내의 음성을 한 번 합성한다. 이후에는 `.cache/catalog-audio.sqlite3`에서 같은 목소리의 질문을 바로 재생한다. 질문을 추가하거나 수정하면 다음 실행 때 해당 문장만 준비한다.

태블릿의 브라우저는 HTTPS 주소에서만 마이크를 허락한다. 그래서 태블릿 시험은 배포 주소에서 한다. `localhost`는 같은 컴퓨터에서만 예외다.

## 테스트와 측정

| 명령 | 하는 일 | 필요한 것 |
| --- | --- | --- |
| `make test` | 서버, 대화 상태 기계, 응급·일상 문장 136개, 사실 검사, 문자 오류율 함수 테스트 | 없음 |
| `make build` | 타입 검사와 웹 빌드 | 없음 |
| `make eval-run` | 시나리오 카드(`SCENARIO`, 기본 `s01`)대로 말하는 어르신 역할과 안부를 한 번 돌리고, 대화와 추출 결과를 `eval/runs/`에 쓴다 | 없음. LLM 변수가 있으면 추출까지 한다 |
| `make eval-stt` | STT 후보별 문자 오류율을 `eval/stt/report.md`에 쓴다 | `eval/stt/manifest.csv`와 `eval/stt/audio/` 녹음 파일, `OPENAI_API_KEY` |
| `make eval-latency` | 대화 LLM의 턴 응답 시간 중앙값과 90% 값을 `eval/latency.md`에 더한다 | `LLM_BASE_URL`, `LLM_MODEL`. 횟수는 `N` |

`eval/stt/manifest.example.csv`가 매니페스트 형식이다. 녹음 파일은 저장소에 올리지 않는다.

## 배포

`render.yaml`이 Render 설정이다. Render에서 이 저장소로 Blueprint를 만들고, `DEMO_PASSCODE`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`를 비밀 값으로 넣는다. 유료 `starter` 요금제를 쓴다. 무료 요금제는 15분 동안 안 쓰면 잠들어서 시연 중에 첫 응답이 늦다. 에네이 GPU 서버에 함께 올릴지는 GPU 사양을 받은 뒤 정한다.

세션은 서버 메모리에만 있어서 서버를 다시 켜면 지워진다.

## 비밀키 검사

커밋할 때마다 gitleaks가 돌게 하려면 한 번만 설정한다.

```bash
uv tool install pre-commit && pre-commit install
```

GitHub Actions도 푸시할 때마다 gitleaks를 돌린다.

## 폴더

| 경로 | 내용 |
| --- | --- |
| `server/app/domain/models.py` | 데이터 계약. 모든 데이터의 형태가 여기 있다 |
| `server/app/domain/registry.py` | 영역 레지스트리와 지원계획을 읽고 검사한다 |
| `server/app/io/` | STT, TTS 공급자와 LLM 관문(`llm.py`). 모든 LLM 호출이 `llm.py`의 `LLM._send` 한 곳을 지난다 |
| `server/app/dialogue/` | 안부 대화 상태 기계(`machine.py`), 문장 만들기, 세션 처리 |
| `server/app/safety/` | 응급 표현 검사와 AI 발화 검사 |
| `server/app/facts/` | 사실 추출과 세 가지 검사 |
| `server/app/api.py`, `server/app/main.py` | API, 비밀번호 확인, 화면 제공 |
| `web/src/` | 어르신 안부, 담당자 화면, 음성 시험 화면 |
| `data/domains.yaml` | 영역별 질문, 항목, 변화 규칙. 작업치료 지식을 고치는 곳이다 |
| `data/safety/` | 응급 표현 사전, 개발용 응급 문장, AI 발화 검사 규칙 |
| `data/prompts/` | 대화와 사실 추출 프롬프트 |
| `data/plans/`, `data/scenarios/` | 모의 지원계획과 시나리오 카드 |
| `eval/` | 시나리오 실행, STT 문자 오류율, LLM 지연 측정 |
| `docs/api.md` | 서버와 화면 사이 API 계약 |
| `docs/decisions.md` | 결정 기록 |
| `docs/requirements.md` | 요구사항 정의서 |
