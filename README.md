# 돌봄이음

통합돌봄 대상 어르신과 태블릿으로 음성 안부를 나누고, 대화에서 확인된 사실만 담당자용 모니터링 기록 초안과 위험 신호 알림으로 정리하는 시제품이다. 지금은 M0 단계다. 비밀번호로 잠근 서버가 있고, 태블릿에서 녹음, 인식, 재생이 한 바퀴 도는 시험 화면이 있다.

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

브라우저에서 `http://localhost:8000`을 연다. API 키가 없으면 `fake` 공급자가 돌아서, 인식 결과는 항상 "테스트 음성입니다"이고 재생 소리는 0.3초 무음이다.

화면을 고치면서 바로 보려면 서버를 띄운 채로 다른 터미널에서 `make dev-web`을 실행하고 `http://localhost:5173`을 연다.

## 실제 음성으로 시험하기

1. `.env.example`을 `.env`로 복사하고 `DEMO_PASSCODE`, `OPENAI_API_KEY`를 채운다. `STT_PROVIDER`와 `TTS_PROVIDER`는 `openai`로 바꾼다.
2. 환경 변수를 읽고 서버를 띄운다.

```bash
set -a && source .env && set +a && make dev-server
```

태블릿의 브라우저는 HTTPS 주소에서만 마이크를 허락한다. 그래서 태블릿 시험은 배포 주소에서 한다. `localhost`는 같은 컴퓨터에서만 예외다.

## 테스트와 측정

| 명령 | 하는 일 | 필요한 것 |
| --- | --- | --- |
| `make test` | 서버, 레지스트리, 문자 오류율 함수 테스트 | 없음 |
| `make build` | 타입 검사와 웹 빌드 | 없음 |
| `make eval-stt` | STT 후보별 문자 오류율을 `eval/stt/report.md`에 쓴다 | `eval/stt/manifest.csv`와 `eval/stt/audio/` 녹음 파일, `OPENAI_API_KEY` |
| `make eval-latency` | 대화 LLM의 턴 응답 시간 중앙값과 90% 값을 `eval/latency.md`에 더한다 | `ANTHROPIC_API_KEY`. `MODEL`, `EFFORT`, `N`으로 바꾼다 |

`eval/stt/manifest.example.csv`가 매니페스트 형식이다. 녹음 파일은 저장소에 올리지 않는다.

## 배포

`render.yaml`이 Render 설정이다. Render에서 이 저장소로 Blueprint를 만들고, `DEMO_PASSCODE`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`를 비밀 값으로 넣는다. 유료 `starter` 요금제를 쓴다. 무료 요금제는 15분 동안 안 쓰면 잠들어서 시연 중에 첫 응답이 늦다.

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
| `server/app/io/` | STT, TTS 공급자. 이름으로 고르는 딕셔너리 하나씩이다 |
| `server/app/main.py` | API, 비밀번호 확인, 화면 제공 |
| `web/src/` | 태블릿 화면 |
| `data/domains.yaml` | 영역별 질문, 항목, 변화 규칙. 작업치료 지식을 고치는 곳이다 |
| `data/plans/`, `data/scenarios/` | 모의 지원계획과 시나리오 카드 |
| `eval/` | STT 문자 오류율, LLM 지연 측정 |
| `docs/decisions.md` | 결정 기록 |
| `docs/requirements.md` | 요구사항 정의서 |
