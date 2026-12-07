# M1 API 계약

서버(server/)와 웹 화면(web/)은 이 문서로만 만난다. 바꿀 때는 이 문서를 먼저 고친다.
모든 경로는 `/api/health`를 빼고 HTTP Basic 인증(비밀번호 `DEMO_PASSCODE`)을 거친다.
시각은 모두 시간대가 붙은 ISO 8601 문자열이다. 화면은 한국 시각으로 바꿔 보여준다.

## 데이터 모양

`server/app/domain/models.py`의 타입을 JSON으로 그대로 내보낸다.

```ts
type SessionState = "scheduled" | "in_progress" | "completed" | "stopped" | "escalated" | "no_answer";
type Severity = "urgent" | "warning" | "watch";
type Certainty = "confirmed" | "inferred" | "unconfirmed";
type Period = "today" | "since_last" | "earlier";
type Extraction = "not_started" | "pending" | "done" | "failed" | "skipped";

interface Turn { index: number; speaker: "ai" | "elder"; text: string; at: string | null }

interface Fact {
  session_id: string; domain: string; item: string;
  value: number | boolean | string | null;
  certainty: Certainty; period: Period;
  evidence_turn: number | null; evidence_quote: string | null;
}

interface Alert {
  id: string; client_id: string; session_id: string;
  severity: Severity; source: "emergency_rule" | "change_rule" | "no_answer";
  rule_id: string; evidence_quotes: string[];
  status: "new" | "acknowledged" | "resolved";
}

// 전화를 받지 않았거나(no_answer.missed) 거절했을 때(no_answer.declined). 대화가 없어 통화에 붙는다.
interface CallAlert extends Omit<Alert, "session_id"> { session_id: null; call_id: string }

interface SessionView {
  id: string; client_id: string; state: SessionState;
  started_at: string | null; ended_at: string | null;
  turns: Turn[];
  awaiting_reply: boolean;        // 진행 중이면 true. 끝나면 false
  alerts: Alert[];
  facts: Fact[];                  // 세 가지 검사를 통과한 사실만
  rejected_facts: number;         // 검사에서 버린 사실 수
  extraction: Extraction;
  extraction_note: string | null; // 예: "LLM이 연결되지 않아 사실 추출을 건너뛰었어요."
}
```

`GET /api/domains`는 `data/domains.yaml`의 영역 목록을 `DomainSpec` 모양 그대로 준다.
화면은 여기서 영역 이름(`label`), 항목 이름(`items[].label`), 단위(`unit`), 척도 설명(`anchors`)을 읽는다.

`GET /api/clients`는 `SupportPlan` 목록을 준다. 대상자 정보는 `plan.client`에 있다.

## 경로

| 방법 | 경로 | 본문 | 응답 | 오류 |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | 없음 | `{ok, stt, tts, llm, emergency_ai, listen_ai}`. `emergency_ai`와 `listen_ai`는 모델 이름이나 `none` | 없음 |
| GET | `/api/domains` | 없음 | `DomainSpec[]` | 없음 |
| GET | `/api/clients` | 없음 | `SupportPlan[]` | 없음 |
| GET | `/api/clients/{client_id}/sessions` | 없음 | `SessionView[]` (최근 것이 먼저) | 404 대상자 없음 |
| POST | `/api/sessions` | `{client_id}` | `SessionView` (첫 AI 인사가 들어 있음) | 404 대상자 없음 |
| GET | `/api/sessions/{session_id}` | 없음 | `SessionView` | 404 |
| POST | `/api/sessions/{session_id}/reply` | `{text}` (1~500자) | `SessionView` | 404, 409 끝난 세션, 422 |
| POST | `/api/sessions/{session_id}/no-response` | 없음 | `SessionView` | 404, 409 끝난 세션 |
| GET | `/api/alerts?client_id=` | 없음 | `(CallAlert \| Alert)[]` (통화 알림 다음에 대화 알림. 각각 최근 것이 먼저) | 없음 |

`reply`와 `no-response`의 응답에는 방금 생긴 AI 발화가 `turns` 끝에 붙어 있다.
세션이 끝나면 `awaiting_reply`가 false가 되고, 서버가 뒤에서 사실 추출을 시작한다.
화면은 `extraction`이 `pending`인 동안 2초마다 `GET /api/sessions/{id}`로 다시 읽는다.

### 복지 안내, 대면 면담, 돌봄 과정

| 방법 | 경로 | 본문 | 응답 | 오류 |
| --- | --- | --- | --- | --- |
| GET | `/api/clients/{client_id}/welfare` | 없음 | `{today, source, url, offers}`. `today`는 오늘의 안내나 `null` | 404 |
| GET | `/api/welfare/requests` | 없음 | 알아봐 달라고 했거나 뜻이 분명하지 않은 답 중 처리 전인 것 | 없음 |
| POST | `/api/welfare/requests/{session_id}/handled` | 없음 | 처리한 안내 | 404 |
| POST | `/api/visits` | `{client_id, interviewer}` (1~40자) | `Visit`. 오늘 시작해 마치지 않은 면담이 있으면 그것을 준다. 지난날 열어 둔 면담은 마지막 답을 적은 때로 마친다 | 404, 422 |
| GET | `/api/visits/{session_id}` | 없음 | `Visit` `{session, items, emergency, waiting}`. 저장 중인 답이 있으면 끝나기를 기다린다 | 404 |
| PUT | `/api/visits/{session_id}/answers/{index}` | `{text}` (500자까지, 비우면 지움) | `Visit`. 이번 답이 응급 표현이면 같은 글을 다시 보내도 `emergency`가 있다. 고쳐 적는 동안에는 처리 전 알림의 글만 바꾼다 | 404, 409 마친 면담, 422 |
| POST | `/api/visits/{session_id}/emergency` | `{category, index}` | `Visit`. 긴급 알림을 남긴다 | 404, 409, 422 |
| POST | `/api/visits/{session_id}/finish` | 없음 | `SessionView` | 404 |
| GET | `/api/care-process` | 없음 | `{today, steps, rows}` | 없음 |
| PUT | `/api/clients/{client_id}/care-process` | `{dates}` (단계별 날짜) | `{today, steps, rows}` | 404, 422 순서가 틀리거나 미래 날짜 |

`SessionView.interviewer`는 대면 면담을 한 사람이다. AI 안부면 `null`이다. 대면 면담의 질문도 `speaker: "ai"`로 저장한다.

`Visit.emergency`는 이번 요청에서 찾은 응급이다. `Visit.waiting`은 담당자가 아직 해결하지 않은 이 면담의 응급을 종류마다 하나씩 담는다. 면담을 다시 열면 화면이 이것으로 응급 안내를 다시 보인다. 마친 면담이면 비어 있다.

### 말투 측정

| 방법 | 경로 | 본문 | 응답 | 오류 |
| --- | --- | --- | --- | --- |
| GET | `/api/speech-check` | 없음 | `{id, ask, emergency}[]`. `data/speech_check.yaml`의 질문 20개 | 없음 |
| POST | `/api/speech-check` | `{said, heard}` (500자까지, `heard`는 비어도 됨) | `{cer, caught}`. `caught`는 들린 글이 응급 확인에 걸렸는지다. 알림과 기록을 남기지 않는다 | 422 |

## 대화 흐름 (v0.1)

1. 인사. AI가 인사하고 안부를 여쭤도 되는지 묻는다.
2. 영역별 확인. `data/domains.yaml`에 적힌 영역 순서대로 각 영역의 첫 질문을 한 번씩 묻는다.
3. 마무리. 더 하실 말씀이 있는지 묻는다.
4. 종료. 인사하고 `completed`로 닫는다.

어느 단계에서든 아래로 갈 수 있다.

- 응급 표현이 확실하면 고정 안내문을 말하고 `escalated`로 닫는다. 긴급(urgent) 알림이 생긴다.
- 응급 표현이 애매하거나, 켜 둔 AI 응급 확인(`EMERGENCY_AI=1`)이 의심하면 확인 질문을 한다. 대답이 분명한 부정이면 하던 대화로 돌아가고, 아니면 안내문으로 넘어간다.
- 대답이 없으면(`no-response`) 한 번 다시 묻고, 두 번째에는 `no_answer`로 닫는다. 주의(watch) 알림이 생긴다.
- 마무리 질문 전에 종료 버튼을 누르거나 "그만할게요"라고 하면 `stopped`로 닫는다. 그때까지 들은 답은 사실 추출과 변화 규칙에 그대로 쓴다.

대화 중 요청(`reply`, `no-response`, `end`)과 전화의 `missed`, `decline`은 요청 수 제한(`REQUESTS_PER_MINUTE`)을 받지 않는다. 응급 답변이 막히면 안 되기 때문이다. 음성 요청(`/api/voice/`)은 다른 요청과 따로 센다.
