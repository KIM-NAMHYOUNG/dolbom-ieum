# 돌봄이음 인수인계

2026년 11월 22일 기준 · 브랜치 `feat/care-workspace` · 기능 기준 커밋 `144f2f0`

돌봄이음은 브라우저에서 어르신과 안부 통화를 진행하고, 담당자가 면담 항목을 대화 원문과 대조해 기록을 검토하는 시제품입니다. 처음 인수받는 분은 2장의 순서로 실행한 뒤 아래 시연을 따라가면 됩니다.

저장소 주소(접근 권한 필요)
https://github.com/KIM-NAMHYOUNG/dolbom-ieum/tree/feat/care-workspace

## 1. 화면에서 확인할 수 있는 것

| 메뉴 | 작업 |
| --- | --- |
| 통화 `#/calls` | 완료·예약·진행 중·미완료(부재, 무응답, 중간 종료)·취소 내역을 대상자와 날짜로 조회합니다. 왼쪽에서 통화를 고르면 넓은 오른쪽 영역에 통화 결과와 이전 연락이 표시됩니다. 면담이 있는 통화에서는 기록을 바로 열 수 있습니다. |
| 대상자 `#/staff?view=clients` | 이름이나 ID로 대상자를 찾고, 프로필에서 돌봄 목표·안부 요일·연계 서비스·최근 면담을 확인합니다. 새 대상자를 등록하거나 지원계획을 수정할 수 있습니다. |
| 기록 `#/records` | 면담을 사람별로 묶고 그 안에서 통화 날짜별로 보여줍니다. 검토 대기·초안·승인 완료로 좁힐 수 있습니다. 상세 화면 안에서도 같은 사람의 다른 날짜 또는 같은 날의 다른 통화를 선택할 수 있습니다. |
| 전화 받기 `#/call` | 대상자와 수신 대기를 설정하고 시험 전화를 받거나 진행 중인 대화를 이어갑니다. ‘예약 일정’에서 웹 통화를 예약할 수 있습니다. 예약 알림을 받으려면 수신 화면을 열어 두어야 합니다. |

### 공통 대상자 검색

통화·대상자·기록은 검색과 선택을 한 칸에서 합니다. 칸을 누르면 명단이 열리고, 이름 일부를 입력하면 후보와 화면 결과가 함께 좁혀집니다. 클릭이나 방향키와 Enter로 선택하고, ‘전체 대상자’를 고르면 선택이 풀립니다.

### 처음 보여줄 시연

1. 2장의 시연 자료를 추가한 뒤 **기록**에서 `김 영`을 입력하고 **김영희 어르신 (시연)**을 선택합니다.
2. 최근 날짜의 **검토 대기** 면담을 열고 체크리스트에서 **기분**을 누릅니다. 왼쪽에 대화에서 얻은 값이, 넓은 오른쪽 영역에 해당 질문과 답변 원문이 보입니다. 확인할 답변이 없는 항목은 **미기록**으로 표시합니다.
3. 상세 화면의 날짜를 이전 면담으로 바꿔 같은 사람의 **승인 완료** 기록을 확인합니다. 검토 대기 면담에서는 **검토하기**로 요약·메모를 편집하고 초안 저장 또는 승인할 수 있습니다. 승인을 확정하면 읽기 전용이 됩니다.

## 2. 새 PC에서 실행하기

**기본 준비물**은 Git, uv, Python 3.12, Node.js 22.12 이상입니다. 최초 설치에는 인터넷이 필요합니다. 통화 내역·대상자·기록 화면은 API 키 없이 확인할 수 있습니다. 기존 PC의 통화 DB, 녹음 파일, 환경 설정, 음성 모델은 공유본에 포함되지 않습니다.

GitHub 링크에서 404가 보이면 저장소 초대를 수락한 계정으로 로그인하세요. 아래 명령은 이번 작업이 올라간 브랜치를 직접 받습니다.

### 소스 받기와 웹 빌드

```sh
git clone -b feat/care-workspace https://github.com/KIM-NAMHYOUNG/dolbom-ieum.git
cd dolbom-ieum
uv sync --frozen
npm --prefix web ci
npm --prefix web run build
```

### Windows PowerShell에서 시작

저장소 폴더에서 다음을 실행하고 브라우저에서 http://127.0.0.1:8030/#/calls 를 엽니다. 새 DB에는 기본 대상자 4명이 있으며 면담 기록은 비어 있습니다. 아래 절차로 화면 시연에 쓸 면담을 채울 수 있습니다.

```powershell
$env:DEV_NO_AUTH = "1"
$env:DEMO_RECORDS = "0"
uv run uvicorn app.main:app --app-dir server --host 127.0.0.1 --port 8030
```

### 화면과 같은 시연 면담 넣기

서버가 한 번 시작된 것을 확인하고 **Ctrl+C**로 종료합니다. 같은 PowerShell에서 아래 명령을 실행합니다. 새 PC 기준으로 대상자는 총 7명이 됩니다. 그중 시연 대상자 3명이 면담을 2건씩 갖고 있어 기록 화면에는 검토 대기·초안·승인 완료가 각각 2건씩 보입니다. 같은 자료를 다시 넣어도 중복 생성되지 않습니다.

```powershell
$env:PYTHONPATH = "server"
uv run python -m app.care_desk_samples --database .cache/dolbom-sessions.db
uv run uvicorn app.main:app --app-dir server --host 127.0.0.1 --port 8030
```

**macOS·Linux**에서는 환경 변수 설정을 `export DEV_NO_AUTH=1 DEMO_RECORDS=0`과 `export PYTHONPATH=server`로 바꾸면 나머지 명령은 같습니다. `DEMO_RECORDS=1`은 별도 DB에 기본 면담 3건을 만드는 다른 시연 모드입니다.

## 3. 실제 음성 통화와 개발 확인

### Windows에서 음성 켜기

1. 2장의 빌드 후 README의 **실제 음성으로 시험하기**에 따라 별도 음성 환경을 만들고 Whisper와 Supertonic 모델을 내려받습니다. 이 준비는 PC마다 한 번씩 필요합니다. [음성 설치 명령](https://github.com/KIM-NAMHYOUNG/dolbom-ieum/blob/feat/care-workspace/README.md#실제-음성으로-시험하기)
2. 8030 포트에서 기본 앱이 실행 중이면 Ctrl+C로 종료합니다. 같은 PowerShell에서 아래 명령으로 음성 서버와 앱을 시작합니다. GPU 설정이 없는 Windows PC용 명령입니다.

```powershell
.\tools\run_voice_demo.ps1 -SttModel large-v3-turbo -SttDevice cpu
```

3. http://127.0.0.1:8030/#/call 에서 마이크를 허용합니다. 진행 중인 통화가 없는 시연 대상자로 **시험 전화 걸기 → 받기**를 선택합니다. 자동 듣기를 켜면 질문 재생 후 듣기를 시작하고 말이 끝나면 전사합니다. 자동 전송을 켜면 명확한 답변은 바로 보내고, 확인이 필요한 답변은 입력칸에서 수정한 뒤 보낼 수 있습니다.

**재생과 전사**에는 한국어 Supertonic-3 F3 음성과 faster-whisper를 사용합니다. 기본 녹음 경로는 약 1초간 말이 없으면 발화가 끝났다고 판단합니다. 고정 질문은 미리 합성하지만 새 문장이나 CPU 전사에는 처리 시간이 추가됩니다. 소리나 전사가 나오지 않으면 마이크 권한과 자동 듣기 설정, 음성 서버(인식 8179·합성 8094)의 로그 `.cache/speech-*.err.log`를 확인합니다.

**언어 모델 연결**은 선택 사항입니다. 기본 모드에서는 등록된 질문을 사용합니다. 생성형 응답과 모델 기반 사실 추출을 시험하려면 README의 **LLM 연결하기**에 따라 별도 모델 서버를 연결합니다.

### 다음 개발자가 볼 파일

| 작업 | 시작할 파일 |
| --- | --- |
| 메뉴와 통합 검색 | `web/src/route.ts`, `web/src/ClientPicker.tsx` |
| 통화·대상자 | `web/src/CallsPage.tsx`, `web/src/ClientsPage.tsx` |
| 면담 기록·원문·승인 | `web/src/RecordsPage.tsx`, `web/src/DeskReview.tsx`, `server/app/interview_review.py` |
| 웹 통화·전사·합성 | `web/src/WebCallPage.tsx`, `web/src/useCheckinVoice.ts`, `tools/local_speech.py` |

**검증 결과** · 기능 기준 커밋에서 웹 테스트 40건과 타입 검사·프로덕션 빌드가 통과했습니다. 백엔드는 기본 환경에서 315건이 통과했고, 기본 환경에 NumPy가 없어 생략한 음성 테스트 1건도 음성 환경의 NumPy로 별도 통과했습니다. 320·390·1440px 화면에서 대상자 선택과 검색을 확인했습니다.

빈 DB에 시연 면담 6건을 넣고 서버를 재시작한 후에도 6건이 유지됐습니다. 로컬 음성 서버에서는 한국어 예문 한 문장을 합성해 다시 전사했을 때 띄어쓰기와 문장부호를 제외한 내용이 일치했습니다.

**검증 명령** · 저장소 루트에서 `uv run pytest -q`, `npm --prefix web test`, `npm --prefix web run build`를 실행합니다. 승인이나 예약을 시연할 때는 동봉한 가상 대상자를 사용하세요.
