# 돌봄이음

통합돌봄을 받는 어르신과 음성으로 안부를 나누고, 어르신이 실제로 한 말만 근거로 담당자의 모니터링 기록 초안과 위험 신호 알림을 만드는 시제품이다. 작업치료 전공 학생 팀 OTT가 2026년 My AI 랩 프로젝트로 만들었다.

> 시연과 가상 자료 시험에만 쓴다. 실제 어르신의 돌봄을 판단하는 데 쓰지 않는다. 알림은 화면에만 뜨고 119나 담당자에게 연락하지 않는다. 실제 개인정보를 넣지 않는다.

## 하는 일

1. 어르신의 지원계획에 맞춰 식사, 복약, 낙상 등 10개 영역을 쉬운 말로 하나씩 묻는다.
2. 대화 중에 응급 표현을 찾는다. 위험하면 119에 전화하시라고 안내하고 담당자 화면에 알림을 남긴다.
3. 통화가 끝나면 대화에서 사실을 뽑는다. 어르신이 한 말에 글자 그대로 있는 것만 남긴다.
4. 지난 안부와 비교해 끼니가 줄거나 약을 거르는 변화를 알린다.
5. 담당자가 근거가 된 말을 보면서 기록을 고치고 승인한다.

3번과 4번은 LLM이나 Claude를 켜야 돈다. 안부 끝에는 복지 서비스를 하루에 하나 알린다. 내용은 `data/welfare.yaml`에서 고친다.

## 화면

| 주소 | 내용 |
| --- | --- |
| `#/call` | 전화를 받듯 음성으로 안부를 나눈다. 예약한 전화는 이 화면을 열어 두어야 울린다 |
| `#/checkin` | 글로 안부를 나눈다 |
| `#/visit` | AI와 이야기하기 꺼리는 분께 사람이 묻고 적는다. 같은 질문과 같은 응급 사전을 쓴다 |
| `#/calls` | 통화 내역과 결과 |
| `#/records` | 면담 기록을 근거 발화와 대조해 고치고 승인한다 |
| `#/staff` | 알림, 예정된 안부, 모니터링 기록 초안 |
| `#/process` | 신청부터 모니터링까지의 날짜와 기한. 처음 보이는 날짜는 가상이다 |
| `#/speech-check` | 어르신이 평소 쓰는 말을 얼마나 알아듣는지 잰다 |

## 아직 아닌 것

- 일반 전화망에 연결되지 않는다. 브라우저에서만 통화한다.
- 실제 어르신의 말로 잰 음성 인식률과 정리 정확도가 없다.
- 질문은 정해 둔 문장이다. AI가 자유롭게 대화하지 않는다.
- 응급 확인이 모든 위험한 말을 잡는다고 보장하지 않는다.

## 처음 실행하기

필요한 것은 [uv](https://docs.astral.sh/uv/)와 Node.js 22.12 이상이다. API 키는 없어도 된다.

```bash
git clone https://github.com/KIM-NAMHYOUNG/dolbom-ieum.git && cd dolbom-ieum
```

```bash
uv sync && npm --prefix web ci && make build
```

```bash
DEV_NO_AUTH=1 make dev-server
```

브라우저에서 `http://localhost:8000`을 연다. `DEV_NO_AUTH=1`은 비밀번호 없이 여는 설정이라 내 컴퓨터에서만 쓴다. 아무것도 설정하지 않아도 이렇게 돈다.

- 질문은 `data/domains.yaml`의 문장을 그대로 쓴다.
- 응급 사전, 글 안부, 대면 면담, 담당자 화면을 쓸 수 있다.
- 사실 추출은 건너뛰었다고 화면에 나온다.
- 음성은 인식 서버와 합성 서버가 따로 있어야 한다. "실제 음성으로 시험하기"를 본다.

처음에는 면담 기록이 비어 있다. 가상 어르신 3명의 면담 6건을 채우려면 서버를 끄고 아래를 실행한 뒤 다시 켠다. 화면을 따라가는 순서는 [인수인계 문서](docs/handoff.md)에 있다.

```bash
PYTHONPATH=server uv run python -m app.care_desk_samples --database .cache/dolbom-sessions.db
```

화면을 고치면서 바로 보려면 서버를 띄운 채로 다른 터미널에서 `make dev-web`을 실행하고 `http://localhost:5173`을 연다.

## LLM 연결하기

기본은 LLM 없이 돈다. 오픈소스 모델이나 Claude를 골라 켤 수 있다. 왜 이렇게 정했는지는 [결정 기록](docs/decisions.md)에 있다.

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

`render.yaml`은 Render 설정 초안이다. 이 설정으로 실제 배포를 확인하지는 않았다. Render에서 이 저장소로 Blueprint를 만들고, `DEMO_PASSCODE`, `OPENAI_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`를 비밀 값으로 넣는다. 음성 인식과 합성에 OpenAI를 쓰는 설정이라 목소리가 외부로 나간다. 유료 `starter` 요금제를 쓴다. 무료 요금제는 15분 동안 안 쓰면 잠들어서 시연 중에 첫 응답이 늦다.

안부와 면담 기록은 SQLite 파일에 남는다. 기본 위치는 `.cache/dolbom-sessions.db`와 `.cache/dolbom-drafts.db`이고, `SESSION_DB_PATH`와 `DRAFT_DB_PATH`로 바꾼다. `render.yaml`에는 디스크가 없어서 다시 배포하면 지워진다.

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
| `server/app/io/` | STT, TTS 공급자와 LLM 관문. 맞장구와 사실 추출은 `llm.py`, 통화 중 Claude 호출은 `claude_json.py`를 지난다. 나가는 글은 `pseudonymization.py`로 가린다 |
| `server/app/dialogue/` | 안부 대화 상태 기계(`machine.py`), 문장 만들기, 세션 처리 |
| `server/app/safety/` | 응급 표현 검사와 AI 발화 검사 |
| `server/app/facts/` | 사실 추출과 세 가지 검사 |
| `server/app/api.py`, `server/app/main.py` | API, 비밀번호 확인, 화면 제공 |
| `web/src/` | 화면 |
| `data/domains.yaml` | 영역별 질문, 항목, 변화 규칙. 작업치료 지식을 고치는 곳이다 |
| `data/safety/` | 응급 표현 사전, 개발용 응급 문장, AI 발화 검사 규칙 |
| `data/prompts/` | 맞장구, 응급 확인, 말 알아듣기, 사실 추출 프롬프트 |
| `data/plans/`, `data/scenarios/` | 모의 지원계획과 시나리오 카드 |
| `eval/` | 시나리오 실행, STT 문자 오류율, LLM 지연 측정 |
| `docs/api.md` | 서버와 화면 사이 API 계약 |
| `docs/decisions.md` | 결정 기록 |
| `docs/requirements.md` | 요구사항 정의서 |

## 라이선스

코드와 이 저장소의 문서, 가상 자료는 [MIT 라이선스](LICENSE)로 공개한다. 아래는 예외다.

- 글꼴은 SIL Open Font License를 따른다(`web/public/licenses/`).
- `data/welfare.yaml`은 보건복지부 안내서의 내용을 쉬운 말로 줄인 것이다. 출처와 쪽수가 파일에 있다.
- 음성 모델은 저장소에 들어 있지 않다. 내려받는 모델의 라이선스를 따른다.
